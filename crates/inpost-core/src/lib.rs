//! Shared core — keep this free of Tauri so checks and (later) MCP/CLI can reuse it.

pub mod check;
pub mod curl;
pub mod envsubst;
pub mod extract;
pub mod httputil;
pub mod openapi;
pub mod script;
pub mod tree;
