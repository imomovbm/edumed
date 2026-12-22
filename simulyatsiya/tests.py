import gzip
import json
import re
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth.models import User
from django.template.loader import get_template
from django.utils.html import escape
from django.test import TestCase, override_settings
from django.urls import reverse

from user.models import UserProfile

from . import files, registry
from .registry import SIMULATIONS, Simulation, enabled_simulations, get_simulation

FAST_HASHER = override_settings(PASSWORD_HASHERS=['django.contrib.auth.hashers.MD5PasswordHasher'])
IDS = ['venadan-qon-olish', 'gluteal-inyeksiya', 'deltoid-inyeksiya', 'insulin-inyeksiya']
# Every zone of an exercise, and the right ones: what the students learn.
ZONES = {
    'venadan-qon-olish': ('A B C D', 'A'),
    'gluteal-inyeksiya': ('I II III IV', 'I'),
    'deltoid-inyeksiya': ('A B C', 'B'),
    'insulin-inyeksiya': ('A B C D E', 'A B'),
}


def make_user(username, role='student'):
    user = User.objects.create_user(username, password='x')
    UserProfile.objects.create(user=user, role=role)
    return user


class RegistryTests(TestCase):
    def test_four_simulations_each_with_a_template(self):
        self.assertEqual([s.id for s in enabled_simulations()], IDS)
        for sim in SIMULATIONS:
            get_template(sim.template)                       # exists and compiles
            self.assertTrue(sim.title and sim.description and sim.icon.startswith('fa-'))

    def test_ids_are_unique_url_slugs(self):
        ids = [s.id for s in SIMULATIONS]
        self.assertEqual(len(ids), len(set(ids)))
        for sim_id in ids:
            self.assertRegex(sim_id, r'^[a-z0-9-]+$')

    def test_disabled_entries_are_hidden(self):
        hidden = Simulation('yashirin', 'Yashirin', 'x', 'fa-eye', enabled=False)
        with mock.patch.object(registry, 'SIMULATIONS', SIMULATIONS + [hidden]):
            self.assertNotIn(hidden, enabled_simulations())
            self.assertIsNone(get_simulation('yashirin'))


@FAST_HASHER
class PanelTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.student = make_user('talaba')
        cls.teacher = make_user('ustoz', 'teacher')
        cls.admin = make_user('admin', 'superadmin')

    def test_navigation_shows_the_panel_for_every_role(self):
        for user in (self.student, self.teacher, self.admin):
            self.client.force_login(user)
            page = self.client.get(reverse('courses:topics'))
            self.assertContains(page, reverse('simulyatsiya:index'), msg_prefix=user.username)
            self.assertContains(page, '<span>Simulyatsiya</span>', html=True)

    def test_list_shows_exactly_the_registered_simulations(self):
        self.client.force_login(self.student)
        page = self.client.get(reverse('simulyatsiya:index'))
        self.assertEqual(page.status_code, 200)
        links = re.findall(r'href="(/simulyatsiya/[^"/]+/)"', page.content.decode())
        self.assertEqual(links, [reverse('simulyatsiya:detail', args=[i]) for i in IDS])
        for sim in enabled_simulations():
            self.assertContains(page, escape(sim.title))
            self.assertContains(page, escape(sim.description))

    def test_list_shows_a_picture_when_there_is_one(self):
        self.client.force_login(self.student)
        new = Simulation('rasmsiz', 'Rasmsiz', 'x', 'fa-eye')
        with mock.patch.object(registry, 'SIMULATIONS', SIMULATIONS + [new]):
            html = self.client.get(reverse('simulyatsiya:index')).content.decode()
        pictures = re.findall(r'<img class="sim-picture" src="([^"]+)"', html)
        self.assertEqual([url.rsplit('/', 1)[1] for url in pictures], [f'{i}.webp' for i in IDS])
        self.assertIn('Rasmsiz', html)
        for url in pictures:
            self.assertEqual(self.client.get(url)['Content-Type'], 'image/webp')

    def test_page_credits_the_authors_of_the_anatomy(self):
        """The licence of the models (CC BY 4.0) asks for it."""
        self.client.force_login(self.student)
        for sim_id in IDS:
            page = self.client.get(reverse('simulyatsiya:detail', args=[sim_id]))
            self.assertContains(page, 'BodyParts3D')
            self.assertContains(page, 'The Database Center for Life Science')
            self.assertContains(page, 'https://creativecommons.org/licenses/by/4.0/')

    def test_each_simulation_opens_in_a_sandboxed_frame(self):
        self.client.force_login(self.student)
        for sim_id in IDS:
            with self.subTest(sim_id=sim_id):
                page = self.client.get(reverse('simulyatsiya:detail', args=[sim_id]))   # a deep link
                self.assertEqual(page.status_code, 200)
                self.assertContains(page, 'Simulyatsiyalarga qaytish')
                iframe = re.search(r'<iframe[^>]*>', page.content.decode()).group(0)
                self.assertIn('sandbox="allow-scripts"', iframe)
                self.assertNotIn('allow-same-origin', iframe)
                self.assertNotIn('allow-top-navigation', iframe)
                self.assertIn('loading="lazy"', iframe)
                self.assertIn(f'src="{reverse("simulyatsiya:frame", args=[sim_id])}"', iframe)
                self.assertIn('title="Simulyatsiya:', iframe)

    def test_frame_document_is_locked_down(self):
        self.client.force_login(self.student)
        for sim_id in IDS:
            with self.subTest(sim_id=sim_id):
                response = self.client.get(reverse('simulyatsiya:frame', args=[sim_id]))
                self.assertEqual(response.status_code, 200)
                csp = response['Content-Security-Policy']
                self.assertIn("default-src 'none'", csp)
                self.assertIn("frame-ancestors 'self'", csp)
                self.assertNotIn('unsafe-inline', csp)
                self.assertNotIn('http', csp)
                self.assertEqual(response['X-Frame-Options'], 'SAMEORIGIN')
                html = response.content.decode()
                nonce = re.search(r"'nonce-([^']+)'", csp).group(1)
                scripts = re.findall(r'<script[^>]*>', html)
                self.assertTrue(scripts)
                for tag in scripts + re.findall(r'<style[^>]*>', html):
                    self.assertIn(f'nonce="{nonce}"', tag)        # nothing runs without the nonce
                self.assertNotRegex(html, r'(src|href)\s*=\s*["\']?(https?:)?//')   # no external resources
                self.assertNotIn('sendPrompt', html)
                self.assertNotIn('class="ti ', html)              # the originals' unloaded icon font
                self.assertIn('Simulation.start(', html)

    def test_nonce_changes_on_every_load(self):
        self.client.force_login(self.student)
        url = reverse('simulyatsiya:frame', args=[IDS[0]])
        self.assertNotEqual(self.client.get(url)['Content-Security-Policy'],
                            self.client.get(url)['Content-Security-Policy'])

    def test_other_pages_still_forbid_framing(self):
        self.client.force_login(self.student)
        self.assertEqual(self.client.get(reverse('simulyatsiya:detail', args=[IDS[0]]))['X-Frame-Options'], 'DENY')

    def test_unknown_simulation_is_a_proper_not_found_page(self):
        self.client.force_login(self.student)
        for name in ('simulyatsiya:detail', 'simulyatsiya:frame'):
            response = self.client.get(reverse(name, args=['yoq-simulyatsiya']))
            self.assertEqual(response.status_code, 404)
            self.assertContains(response, 'Simulyatsiya topilmadi', status_code=404)
            self.assertContains(response, reverse('simulyatsiya:index'), status_code=404)

    def test_anonymous_users_are_sent_to_the_login_page(self):
        for url in (reverse('simulyatsiya:index'), reverse('simulyatsiya:detail', args=[IDS[0]]),
                    reverse('simulyatsiya:frame', args=[IDS[0]])):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 302)
            self.assertTrue(response['Location'].startswith(reverse('user:login')))

    def test_users_without_a_profile_are_blocked(self):
        self.client.force_login(User.objects.create_user('profilsiz', password='x'))
        for url in (reverse('simulyatsiya:index'), reverse('simulyatsiya:frame', args=[IDS[0]])):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 302)
            self.assertEqual(response['Location'], reverse('courses:index'))


class AssetTests(TestCase):
    """The scripts, models and pictures that Django serves itself (files.py)."""

    def test_script_for_the_sandboxed_frame(self):
        response = self.client.get(files.base_url() + 'engine.js')      # no login: the frame sends no cookies
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'text/javascript; charset=utf-8')
        self.assertEqual(response['Access-Control-Allow-Origin'], '*')
        self.assertIn('immutable', response['Cache-Control'])
        self.assertNotIn('Content-Encoding', response)
        packed = self.client.get(files.base_url() + 'engine.js', headers={'accept-encoding': 'gzip, br'})
        self.assertEqual(packed['Content-Encoding'], 'gzip')
        self.assertIn('Accept-Encoding', packed['Vary'])
        self.assertEqual(gzip.decompress(packed.content), response.content)

    def test_old_address_still_works_but_is_not_kept(self):
        response = self.client.get(reverse('simulyatsiya:asset', args=['eski', 'engine.js']))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Cache-Control'], 'no-store')

    def test_nothing_else_is_served(self):
        for name in ('yoq.js', 'models/LICENSE.md', 'three/LICENSE', '../views.py', 'models/../engine.js', '/etc/passwd', 'models'):
            with self.subTest(name=name):
                self.assertEqual(self.client.get(files.base_url() + name).status_code, 404)
        self.assertEqual(self.client.post(files.base_url() + 'engine.js').status_code, 405)

    def test_address_changes_with_the_content(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(files, 'ROOT', Path(folder)):
            versions = set()
            for text in ('1', '2', '3'):
                files._read.cache_clear()
                (Path(folder) / 'a.js').write_text(text)
                versions.add(files.version())
                self.assertEqual(files.find('a.js')[0], text.encode())
        files._read.cache_clear()
        self.assertEqual(len(versions), 3)

    def test_every_imported_module_exists(self):
        for path in files.ROOT.glob('*.js'):
            for name in re.findall(r"from '\./([^']+)'", path.read_text()):
                self.assertIsNotNone(files.find(name), f'{path.name} imports {name}')


@FAST_HASHER
class ExerciseTests(TestCase):
    """The exercises fit the 3D models. (The scripts themselves run only in a browser.)"""
    @classmethod
    def setUpTestData(cls):
        cls.student = make_user('talaba')

    def setUp(self):
        self.client.force_login(self.student)
        self.pages = {i: self.client.get(reverse('simulyatsiya:frame', args=[i])).content.decode() for i in IDS}

    def test_right_zones(self):
        for sim_id, html in self.pages.items():
            with self.subTest(sim_id=sim_id):
                zones = re.findall(r"\{ id: '(\w+)'(.*)", html)
                right = [zone for zone, rest in zones if 'ok: true' in rest]
                self.assertEqual((' '.join(zone for zone, _ in zones), ' '.join(right)), ZONES[sim_id])
                self.assertEqual(html.count('why:'), len(zones) - len(right))      # every mistake is explained

    def test_scripts_of_the_page_exist(self):
        for sim_id, html in self.pages.items():
            urls = re.findall(r"from '([^']+)'", html)
            self.assertEqual(len(urls), 2, sim_id)                                  # the engine and the model
            for url in urls:
                self.assertEqual(self.client.get(url).status_code, 200, url)

    def test_named_parts_are_in_the_model_and_have_names(self):
        names = set(re.findall(r'^  (\w+): \[', (files.ROOT / 'names.js').read_text(), re.M))
        for sim_id, html in self.pages.items():
            with self.subTest(sim_id=sim_id):
                model = re.search(r'models/\w+\.js', html).group(0)
                parts = {part['name'] for part in json.loads(re.search(r'^export default (.*);$', (files.ROOT / model).read_text(), re.M).group(1))['parts']}
                self.assertIn('teri', parts)
                used = ' '.join(re.findall(r'danger: \{.*?\}', html) + re.findall(r'labels: \{.*?\n  \}', html, re.S))
                shown = re.findall(r"(\w+): \[-?\d+, -?\d+(?:, '(\w+)')?\]", used)
                self.assertGreater(len(shown), 5)
                for part, landmark in shown:
                    self.assertIn(part, parts)
                    self.assertIn(landmark or part, names)
