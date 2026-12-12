"""
Strict JSON-Schema input validator and structured error types for MCP tools.
Zero external dependencies; returns clean structured errors without tracebacks.
"""

from __future__ import annotations
import re
from typing import Any


class StructuredMcpError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 400,
        rpc_code: int = -32602,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.rpc_code = rpc_code
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "ok": False,
            "errorCode": self.code,
            "error": self.message,
        }
        if self.details:
            out["details"] = self.details
        return out


class SchemaValidationError(StructuredMcpError):
    def __init__(self, message: str, field: str | None = None) -> None:
        super().__init__(
            code="VALIDATION_ERROR",
            message=message,
            http_status=400,
            rpc_code=-32602,
            details={"field": field} if field else {},
        )


class ApprovalRequiredError(StructuredMcpError):
    def __init__(self, approval: dict[str, Any], message: str) -> None:
        super().__init__(
            code="APPROVAL_REQUIRED",
            message=message,
            http_status=403,
            rpc_code=-32003,
            details={"approvalId": approval.get("id"), "status": approval.get("status"), "approval": approval},
        )


class PolicyDeniedError(StructuredMcpError, PermissionError):
    def __init__(self, message: str, code: str = "POLICY_DENIED", details: dict[str, Any] | None = None) -> None:
        StructuredMcpError.__init__(
            self,
            code=code,
            message=message,
            http_status=403,
            rpc_code=-32003,
            details=details,
        )


class RateLimitExceededError(StructuredMcpError):
    def __init__(self, tool_name: str, limit: int) -> None:
        super().__init__(
            code="RATE_LIMIT_EXCEEDED",
            message=f"Rate limit exceeded for tool '{tool_name}' ({limit}/min).",
            http_status=429,
            rpc_code=-32029,
            details={"tool": tool_name, "limitPerMinute": limit},
        )


def _check_type(value: Any, expected: str, field: str) -> Any:
    if expected == "string":
        if not isinstance(value, str):
            raise SchemaValidationError(f"Field '{field}' must be a string.", field)
        return value
    if expected == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise SchemaValidationError(f"Field '{field}' must be an integer.", field)
        return value
    if expected == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise SchemaValidationError(f"Field '{field}' must be a number.", field)
        return value
    if expected == "boolean":
        if not isinstance(value, bool):
            raise SchemaValidationError(f"Field '{field}' must be a boolean.", field)
        return value
    if expected == "array":
        if not isinstance(value, list):
            raise SchemaValidationError(f"Field '{field}' must be an array.", field)
        return value
    if expected == "object":
        if not isinstance(value, dict):
            raise SchemaValidationError(f"Field '{field}' must be an object.", field)
        return value
    return value


def validate_tool_args(schema: dict[str, Any], raw_args: Any) -> dict[str, Any]:
    if raw_args is None:
        args: dict[str, Any] = {}
    elif not isinstance(raw_args, dict):
        raise SchemaValidationError("Tool arguments must be a JSON object.")
    else:
        args = dict(raw_args)

    properties: dict[str, dict[str, Any]] = schema.get("properties") or {}
    required: list[str] = schema.get("required") or []

    if schema.get("additionalProperties", True) is False:
        unknown = [k for k in args.keys() if k not in properties]
        if unknown:
            raise SchemaValidationError(f"Unexpected argument(s): {', '.join(unknown)}", unknown[0])

    for req_field in required:
        if req_field not in args or args[req_field] is None:
            raise SchemaValidationError(f"Missing required field '{req_field}'.", req_field)
        if isinstance(args[req_field], str) and properties.get(req_field, {}).get("minLength", 0) >= 1:
            if not args[req_field].strip():
                raise SchemaValidationError(f"Field '{req_field}' cannot be empty.", req_field)

    validated: dict[str, Any] = {}
    for key, prop_schema in properties.items():
        if key not in args or args[key] is None:
            if "default" in prop_schema:
                validated[key] = prop_schema["default"]
            continue

        val = args[key]
        expected_type = prop_schema.get("type")
        if expected_type:
            val = _check_type(val, expected_type, key)

        if isinstance(val, str):
            min_len = prop_schema.get("minLength")
            max_len = prop_schema.get("maxLength")
            if min_len is not None and len(val.strip()) < min_len:
                raise SchemaValidationError(f"Field '{key}' must be at least {min_len} characters.", key)
            if max_len is not None and len(val) > max_len:
                raise SchemaValidationError(f"Field '{key}' exceeds max length of {max_len}.", key)
            pattern = prop_schema.get("pattern")
            if pattern and not re.match(pattern, val):
                raise SchemaValidationError(f"Field '{key}' has invalid format.", key)

        if isinstance(val, (int, float)) and not isinstance(val, bool):
            minimum = prop_schema.get("minimum")
            maximum = prop_schema.get("maximum")
            if minimum is not None and val < minimum:
                raise SchemaValidationError(f"Field '{key}' must be >= {minimum}.", key)
            if maximum is not None and val > maximum:
                raise SchemaValidationError(f"Field '{key}' must be <= {maximum}.", key)

        if isinstance(val, list):
            max_items = prop_schema.get("maxItems")
            if max_items is not None and len(val) > max_items:
                raise SchemaValidationError(f"Field '{key}' exceeds max items ({max_items}).", key)
            item_schema = prop_schema.get("items") or {}
            item_type = item_schema.get("type")
            if item_type:
                for idx, item in enumerate(val):
                    _check_type(item, item_type, f"{key}[{idx}]")

        enum_values = prop_schema.get("enum")
        if enum_values is not None and val not in enum_values:
            raise SchemaValidationError(f"Field '{key}' must be one of {enum_values}.", key)

        validated[key] = val

    # Preserve extra optional keys if additionalProperties is permitted
    if schema.get("additionalProperties", True):
        for k, v in args.items():
            if k not in validated:
                validated[k] = v

    return validated
