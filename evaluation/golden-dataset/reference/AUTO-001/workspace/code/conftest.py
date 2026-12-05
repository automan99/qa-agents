"""Minimal ATD conftest for the automation golden reference."""

CASES = {}


def case(case_id, **metadata):
    """Register a test-case decorator for the deterministic mock run."""

    def decorator(func):
        CASES[case_id] = metadata
        func.case_id = case_id
        return func

    return decorator
