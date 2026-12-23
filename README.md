# EDUMED.UZ

Interactive learning platform for future nurses (Uzbek). Built with Django 6 +
SB Admin 2 (Bootstrap 4); the whole interface is in Uzbek.

What it has (sidebar sections):

- **Mavzular** — lecture topics with sections, progress per topic.
- **Simulyatsiya** — hands-on practice on 3D anatomy models: choose the right injection
  site, then bring the needle in at the right angle and depth (venadan qon olish, gluteal,
  deltoid, insulin). See [Simulations](#simulations-simulyatsiya).
- **Mening progressim** — the student's own results; optional AI analysis.
- **Topshiriqlar** — timed quizzes with anti-cheat rules; teachers check written answers
  ("Javoblarni tekshirish").
- **Forumlar** — discussions.
- **Imtihonlar** — proctored exams imported from test files, with a students/groups panel.
  See [Exams](#exams-imtihon).
- **Admin panel** — topics, questions, quizzes, users and roles (administrators).

## Roles

| Role (`UserProfile.role`) | Can do |
|---|---|
| `student` (Talaba) | read topics, practise in simulations, take quizzes and assigned exams, see own results, forums |
| `teacher` (O'qituvchi) | + check short/essay answers ("Javoblarni tekshirish"), see students' results, run exams ("Imtihonlar") |
| `moder` (Moder) | + delete any forum post / comment / topic comment |
| `superadmin` (SuperAdmin) | everything: topics, questions, quizzes, users, roles, password resets, CSV report |

A Django superuser (`createsuperuser`) is treated as `superadmin` automatically.
Roles are changed on a user's page (Admin panel → Foydalanuvchilar → user).

## Setup

```bash
python -m venv venv
source venv/bin/activate            # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Create `.env` next to `manage.py`:

```ini
DJANGO_SECRET_KEY=change-me
DEBUG=False
DB_NAME=edumed
DB_USER=edumed
DB_PASSWORD=secret
# DB_HOST=localhost
# DB_PORT=3306

# --- optional ---------------------------------------------------------
# DB_ENGINE=sqlite                  # quick local run without MySQL
# ALLOWED_HOSTS=edumed.uz,www.edumed.uz,127.0.0.1,localhost
# CSRF_TRUSTED_ORIGINS=https://edumed.uz,https://www.edumed.uz
# HTTPS hardening, enable once the site is served only over HTTPS:
# SECURE_SSL_REDIRECT=True
# SESSION_COOKIE_SECURE=True
# CSRF_COOKIE_SECURE=True
# SECURE_HSTS_SECONDS=31536000
# USE_X_FORWARDED_PROTO=True        # behind nginx that sets X-Forwarded-Proto
# Claude AI analysis on the profile page ("AI orqali baholash"):
# ANTHROPIC_API_KEY=sk-ant-...
# ANTHROPIC_MODEL=claude-opus-5-5
```

The `static/` folder (SB Admin 2 vendor files, `img/avatar.png`, `manifest.json`,
`service-worker.js`) is not in git — copy it to the server as before.

```bash
python manage.py migrate
python manage.py load_topics        # optional: the 6 nursing lecture topics
python manage.py createsuperuser
python manage.py runserver
```

## After updating an existing server

```bash
python manage.py migrate                          # adds quiz duration, violation count, teacher feedback, ...
python manage.py recalculate_scores --dry-run     # preview fixes for old results
python manage.py recalculate_scores               # apply them
python manage.py collectstatic                    # if you serve static files with collectstatic
```

`recalculate_scores` fixes results stored by the old grader (true/false answers
were always marked wrong) and recomputes every student's topic progress.

If you enable the AI analysis, the request can take 10–30 seconds: give the WSGI
server enough time (e.g. `gunicorn --timeout 90`).

## Exams (`/imtihon/`)

A proctored exam platform for any number of exams. Teachers and administrators open it
from the sidebar ("Imtihonlar", `/imtihon/boshqaruv/`); students sign in at `/imtihon/`
with the login and password their teacher gave them and see only the exams assigned to
their group (or to them personally).

1. **Talabalar** — add students quickly: login, password (at least 6 characters, digits
   only are fine), full name and group (a new group can be created on the spot; the form
   stays open for the next student). Passwords are stored only as hashes and are never
   shown again — reset one on the student's page. **Guruhlar** — create, rename, delete.
2. **Imtihonlar → Yangi imtihon** — upload the tests as a `.txt` file. Every problem is
   listed with its question and line number (no correct answer, more than one correct
   answer, fewer than 2 options, duplicate options, empty question, wrong file type, file
   too large, unreadable encoding); fix them in the editor on the same page, re-check and
   save. The exam is created as a draft.
3. On the exam page set the duration, an optional start/end time (a running test ends at
   the end time), how many questions each student gets (all, or a random N), shuffling of
   questions and options, the leave limit, and the groups/students; then **Eʼlon qilish**.
4. **Kuzatuv va natijalar** — live dashboard (who is writing, time left, leaves of the exam
   window, scores), each student's answers and event log, proctor actions (extra time,
   another computer, reopen, reset), and CSV / Excel export. **Imtihonni yakunlash** closes
   the exam and grades the tests still running.

Test file format (UTF-8 or Windows-1251 text; Uzbek Latin/Cyrillic, Russian and symbols are fine):

```text
Savol matni?
====
#Toʻgʻri javob
====
Notoʻgʻri javob
====
Notoʻgʻri javob
++++
Keyingi savol?
...
```

`++++` ends a question, `====` separates the options, `#` marks the one correct option
(`\#` for a text that really starts with `#`). Questions and options may span several lines.

For developers: file formats live in `imtihon/importers/` — a new format is a
`BaseParser` subclass (`extensions` + `parse_text`) added to `PARSERS`. Students are
created only through `user.students.create_student(login, password, full_name, group)`,
which a future Excel/CSV import of students can reuse.

## Simulations (`/simulyatsiya/`)

Every signed-in user with a profile (students, teachers, administrators) can open the
**Simulyatsiya** panel. Each card opens one exercise on a 3D anatomy model. The student can
turn the body (mouse, finger or arrow keys), zoom in, look under the skin (muscles, vessels
and nerves, bones; a tap names a structure) and works in two steps:

1. **Joyni tanlash** — choose the lettered area where the injection should go. After a wrong
   choice the model shows what the needle would hurt there.
2. **Ignani kiritish** — set the angle and the depth, with the sliders or by dragging the
   syringe. A block of tissue beside the body shows where the tip of the needle is.

Every answer gets an immediate "To'g'ri / Noto'g'ri" explanation, and there is a hint and a
"Qayta urinish" button. Nothing is saved.

Each simulation runs in a sandboxed iframe (`sandbox="allow-scripts"`, no same-origin): it
cannot read the site's cookies or storage and cannot navigate the page. Its own
Content-Security-Policy allows only the site's own scripts and blocks every other request.
These scripts, the models and the pictures are in `simulyatsiya/assets/`. Django serves them
itself at `/simulyatsiya/fayl/…`, so there is nothing to copy and no CDN, and `collectstatic`
does not matter. If a simulation says "3D model yuklanmadi", check that the web server passes
that address on to Django: a rule like `location ~* \.js$` in nginx would take it away.
Without WebGL 2 the model is drawn in a simpler way.

| In `simulyatsiya/assets/` | What it is |
|---|---|
| `engine.js` | the exercise: steps, answers, score. Its first lines explain every setting |
| `stage.js`, `look.js`, `tissue.js`, `syringe.js`, `renderers.js`, `model.js` | the 3D view |
| `names.js` | Latin and Uzbek names of the structures |
| `models/*.js` | anatomy: `qol` (arm), `yelka` (shoulder), `dumba` (pelvis), `qorin` (abdomen) |
| `cards/*.webp` | pictures for the list page |
| `three/` | [Three.js](https://threejs.org) 0.185.1, unchanged |

**Adding a simulation** (no other changes needed):

1. Copy one of `simulyatsiya/templates/simulyatsiya/sims/*.html` to `<id>.html`. It extends
   `simulyatsiya/frame_base.html`, imports a model and calls `Simulation.start({...})` with
   the zones (in millimetres on the skin), the explanations, the names to show, the syringe
   and the rules of step 2 (`technique`; without it the exercise has step 1 only). The
   instructions and hints are template blocks.
2. Add an entry to `SIMULATIONS` in `simulyatsiya/registry.py`: `id` (the file name and
   the URL), `title`, `description`, `icon` (a Font Awesome icon) and optionally
   `enabled=False` to hide it.
3. Optional: a picture for the list page, `simulyatsiya/assets/cards/<id>.webp` (800×500).
   It should not give the right place away.

Another part of the body needs a new model. `simulyatsiya/tools/build_models.py` makes the
models from the source anatomy; its first lines explain how. The site itself does not need
that script.

**Licences.** Three.js: MIT. The anatomy is adapted from BodyParts3D, © The Database Center
for Life Science, CC BY 4.0: keep the credit below the exercises (`detail.html`) and
`assets/models/LICENSE.md`. That source has no nerves of the limbs and shows the abdominal
wall as one sheet, so n. medianus, n. radialis, n. axillaris, n. ischiadicus and the borders
of m. rectus abdominis were added along their usual course. The models are for teaching, not
for clinical decisions.

## Tests

```bash
DB_ENGINE=sqlite DJANGO_SECRET_KEY=test python manage.py test           # everything
DB_ENGINE=sqlite DJANGO_SECRET_KEY=test python manage.py test imtihon   # the exam platform only
DB_ENGINE=sqlite DJANGO_SECRET_KEY=test python manage.py test simulyatsiya
```

The importer tests read the teachers' sample file `imtihon/tests/fixtures/q.txt`.
