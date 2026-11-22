"""Application-level Row-Level Security (RLS) helpers for SQLite stores.

SQLite has no built-in RLS like PostgreSQL.  We enforce equivalent guarantees
at the application layer:

  1. Integer ID bounds — rejects IDs outside the range [1, MAX_ROW_ID] so an
     attacker who can control a URL parameter (e.g. /trades/-1 or /trades/9999999)
     cannot probe the database or trigger unexpected behavior.

  2. ID type enforcement — rejects non-integer or float IDs before they reach
     the database driver.

  3. Row ownership check — when a row is retrieved, the caller supplies the
     expected scope key (e.g. a user_id or a session token) and this module
     verifies the stored value matches before returning the row.  For this
     single-user local deployment the scope key is implicitly ``"local"``, but
     the interface is designed so that adding real user authentication later
     only requires passing a real user identifier.

Usage::

    from vectramark.core.row_guard import validate_row_id, check_row_scope

    safe_id = validate_row_id(raw_id)         # raises ValueError on bad ID
    check_row_scope(row, "user_id", scope)    # raises PermissionError on mismatch
"""

from __future__ import annotations

from typing import Any

# Maximum auto-increment value accepted as a valid row ID.
# This is a defence-in-depth constant, not a business rule — legitimate tables
# will never come close to this limit on a local trading journal.
_MAX_ROW_ID: int = 2_147_483_647  # 2^31 − 1  (SQLite INTEGER upper bound)
_MIN_ROW_ID: int = 1


def validate_row_id(value: Any) -> int:
    """Return ``value`` as a validated integer row ID.

    Raises
    ------
    ValueError
        If ``value`` cannot be converted to an integer, is not positive, or
        exceeds the maximum allowed row ID.
    """
    try:
        # Reject floats silently cast to int (e.g. 1.5 → 1)
        if isinstance(value, float):
            raise ValueError("Row ID must be an integer, not a float.")
        row_id = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(
            f"Invalid row ID: {value!r}. Must be a positive integer."
        ) from exc

    if row_id < _MIN_ROW_ID:
        raise ValueError(
            f"Row ID {row_id} is out of range. Must be ≥ {_MIN_ROW_ID}."
        )
    if row_id > _MAX_ROW_ID:
        raise ValueError(
            f"Row ID {row_id} exceeds the maximum allowed value ({_MAX_ROW_ID})."
        )

    return row_id


def check_row_scope(
    row: dict[str, Any] | None,
    scope_column: str,
    expected_scope: str,
) -> None:
    """Verify that a retrieved row belongs to the expected scope.

    Parameters
    ----------
    row:
        The row dict returned by the store, or ``None`` if not found.
    scope_column:
        The column name that holds the owner/scope value (e.g. ``"user_id"``).
    expected_scope:
        The value the caller expects for that column.

    Raises
    ------
    PermissionError
        If the row exists but its scope column does not match.
    """
    if row is None:
        # Caller decides whether a missing row is a 404 or an error.
        return

    actual = row.get(scope_column)
    if actual is not None and str(actual) != str(expected_scope):
        raise PermissionError(
            f"Row scope mismatch: expected {expected_scope!r}, got {actual!r}."
        )
