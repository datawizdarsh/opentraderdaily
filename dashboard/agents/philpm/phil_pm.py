"""Account-pinning wrapper: sets this agent's data dirs INSIDE Python (Hermes does not pass env to
the commands it runs), then runs the real script. Overrides any inherited value."""
import os, runpy, sys
ROOT = os.path.abspath(os.environ.get("OTD_AGENT_ROOT") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", ".."))  # OTD_AGENT_ROOT: tests only
os.environ["TRADER_PHIL_PM_DIR"] = os.path.join(ROOT, "trader", "phil-pm")
os.environ["TRADER_MEMORY_DIR"] = os.path.join(ROOT, "trader", "memory-phil-pm")
os.environ["TRADER_PAPER_DIR"] = os.path.join(ROOT, "trader", "paper-phil-pm-none")
os.makedirs(os.environ["TRADER_PAPER_DIR"], exist_ok=True)
TARGET = os.path.join(ROOT, ".claude", "skills", "phil-polymarket", "phil_pm.py")
if __name__ == "__main__":
    sys.argv = [TARGET] + sys.argv[1:]
    sys.path.insert(0, os.path.dirname(TARGET))
    try:
        runpy.run_path(TARGET, run_name="__main__")
    except SystemExit as e:
        sys.exit(e.code)
