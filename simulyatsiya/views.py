import secrets

from django.contrib.auth.decorators import login_required
from django.http import Http404, HttpResponse
from django.shortcuts import render
from django.views.decorators.clickjacking import xframe_options_sameorigin
from django.views.decorators.http import require_safe

from user.permissions import require_profile

from . import files
from .registry import enabled_simulations, get_simulation

LOGIN_URL = 'user:login'

# The simulation document runs in <iframe sandbox="allow-scripts"> (no same-origin access).
# Its own policy allows only code that carries the nonce, and the modules that code imports
# (our own files, see files.py). Everything else is blocked, including all other network requests.
FRAME_CSP = (
    "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; img-src data:; "
    "base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
)


def _not_found(request, simulation_id):
    return render(request, 'simulyatsiya/not_found.html', {'simulation_id': simulation_id}, status=404)


@login_required(login_url=LOGIN_URL)
@require_profile
def index_view(request):
    cards = [(simulation, files.picture_url(simulation.id)) for simulation in enabled_simulations()]
    return render(request, 'simulyatsiya/index.html', {'cards': cards})


@login_required(login_url=LOGIN_URL)
@require_profile
def detail_view(request, simulation_id):
    simulation = get_simulation(simulation_id)
    if simulation is None:
        return _not_found(request, simulation_id)
    return render(request, 'simulyatsiya/detail.html', {'simulation': simulation})


@login_required(login_url=LOGIN_URL)
@require_profile
@xframe_options_sameorigin
def frame_view(request, simulation_id):
    """The simulation itself, loaded only inside the sandboxed iframe of detail_view."""
    simulation = get_simulation(simulation_id)
    if simulation is None:
        return _not_found(request, simulation_id)
    nonce = secrets.token_urlsafe(16)
    response = render(request, simulation.template,
                      {'simulation': simulation, 'nonce': nonce, 'assets': files.base_url()})
    response['Content-Security-Policy'] = FRAME_CSP.format(nonce=nonce)
    response['Referrer-Policy'] = 'no-referrer'
    response['Cache-Control'] = 'private, no-store'
    return response


@require_safe
def asset_view(request, version, name):
    """A script, 3D model or picture. Public: the sandboxed frame sends no cookies with its requests."""
    packed = name.endswith('.js') and 'gzip' in request.headers.get('Accept-Encoding', '')
    found = files.find(name, packed)
    if found is None:
        raise Http404
    body, content_type = found
    response = HttpResponse(body, content_type=content_type)
    if packed:
        response['Content-Encoding'] = 'gzip'
    response['Vary'] = 'Accept-Encoding'
    response['Access-Control-Allow-Origin'] = '*'
    # A page opened just before an update may ask for the old address: answer it, but do not let it be kept.
    response['Cache-Control'] = 'public, max-age=31536000, immutable' if version == files.version() else 'no-store'
    return response
