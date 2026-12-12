"""
Base metadata definitions for modular MCP tools.
Every tool declares an explicit risk level ('read' | 'write' | 'destructive'),
JSON schema, domain module ID, and read-only eligibility for public builds.
"""

from __future__ import annotations
from dataclasses import dataclass
from typing import Any, Callable, Literal

from config import ServerConfig

RiskLevel = Literal["read", "write", "destructive"]
ToolHandler = Callable[[dict[str, Any], ServerConfig], Any]


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    risk_level: RiskLevel
    module: str
    input_schema: dict[str, Any]
    handler: ToolHandler
    read_only_public: bool = False
    rate_limit_per_min: int | None = None

    def to_mcp_definition(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": f"[{self.risk_level}] {self.description}",
            "inputSchema": self.input_schema,
            "annotations": {
                "readOnlyHint": self.risk_level == "read",
                "destructiveHint": self.risk_level == "destructive",
                "riskLevel": self.risk_level,
                "module": self.module,
            },
        }
