"""The list of simulations.

To add one: write ``templates/simulyatsiya/sims/<id>.html`` (it extends
``simulyatsiya/frame_base.html``, see the existing ones; ``assets/engine.js`` explains the
settings) and add an entry below. A picture for the list page is optional:
``assets/cards/<id>.webp``. Nothing else has to change. ``enabled=False`` hides an entry
without deleting it.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Simulation:
    id: str                   # used in the URL: /simulyatsiya/<id>/
    title: str
    description: str
    icon: str                 # a Font Awesome icon (the site already ships Font Awesome)
    enabled: bool = True

    @property
    def template(self):
        return f'simulyatsiya/sims/{self.id}.html'


SIMULATIONS = [
    Simulation(
        id='venadan-qon-olish',
        title="Venadan qon olish",
        description="Tirsak bukilmasidagi (kubital) venani toping va ignani to'g'ri burchak ostida vena ichiga kiriting.",
        icon='fa-tint',
    ),
    Simulation(
        id='gluteal-inyeksiya',
        title="Gluteal inyeksiya",
        description="Dumba mushagiga inyeksiya uchun xavfsiz kvadrantni aniqlang va ignani mushak ichiga kiriting.",
        icon='fa-syringe',
    ),
    Simulation(
        id='deltoid-inyeksiya',
        title="Deltoid inyeksiya",
        description="Yelkada deltasimon mushakning to'g'ri zonasini toping va ignani mushak ichiga kiriting.",
        icon='fa-user-injured',
    ),
    Simulation(
        id='insulin-inyeksiya',
        title="Insulin (teri osti)",
        description="Qorin terisining to'g'ri zonasini tanlang va insulinni teri osti yog' qavatiga yuboring.",
        icon='fa-prescription-bottle-alt',
    ),
]


def enabled_simulations():
    return [s for s in SIMULATIONS if s.enabled]


def get_simulation(simulation_id):
    """The enabled simulation with this id, or None."""
    return next((s for s in enabled_simulations() if s.id == simulation_id), None)
