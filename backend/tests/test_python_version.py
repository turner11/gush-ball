import sys
from pathlib import Path

BACKEND = Path(__file__).parent.parent


def test_image_and_ci_run_the_pinned_python():
    pinned = (BACKEND / ".python-version").read_text().strip()
    assert f"FROM python:{pinned}-slim" in (BACKEND / "Dockerfile").read_text(), (
        f"Dockerfile base image is not python:{pinned}-slim (.python-version)"
    )
    assert f"{sys.version_info[0]}.{sys.version_info[1]}" == pinned, (
        f"tests run on {sys.version}, .python-version pins {pinned}"
    )
