//! Coding agents spoken to over the Agent Client Protocol (ACP): JSON-RPC
//! over the agent's stdin and stdout. Sinew is the client (the interface);
//! the agent runs its own loop, tools and sign-ins. The first agent is
//! Unharnessed (`unharnessed --mode acp`), run as installed so it keeps its
//! own updates.

mod process;
mod provider;
mod unharnessed;

pub use process::{AcpProcess, AcpSender, Incoming};
pub use provider::UnharnessedProvider;
pub use unharnessed::{
    agent_cwd, command, initialize_params, launch_for, list_models, model_value, split_model,
    status, thinking_level, Launch, UnharnessedStatus, PROVIDER_ID,
};
