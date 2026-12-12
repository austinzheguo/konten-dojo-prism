"""Compare the local bridge with the official v760 CPU implementation."""
import argparse
import subprocess

from prism_runtime import _runtime_env
from setup_prism import MODEL, ROOT, WEIGHTS_DIR, bridge_command


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gpu", action="store_true", help="also test the first CUDA device")
    args = parser.parse_args()
    command = bridge_command()
    test = [*command[:-2], str(ROOT / "tests" / "PrismBridgeTest.java"), str(MODEL)]
    if args.gpu:
        test.append("gpu:0")
    subprocess.run(test, env=_runtime_env(), cwd=WEIGHTS_DIR, check=True)


if __name__ == "__main__":
    main()
