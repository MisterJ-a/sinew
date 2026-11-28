//! The `unharnessed` provider. Agent turns are run by Unharnessed itself
//! (see `sinew_app`'s ACP turn); this provider only describes its models.
//! Tool-less requests (a manual compaction) are refused: Unharnessed
//! compacts its own sessions.

use async_trait::async_trait;
use sinew_core::{
    AppError, EffortMode, ModelCapabilities, ModelRef, Provider, ProviderRequest, ProviderStream,
    Result, TokenEstimate,
};

use crate::unharnessed::PROVIDER_ID;

/// Window assumed for a model the listing did not describe.
const DEFAULT_WINDOW: u32 = 200_000;
const DEFAULT_MAX_OUTPUT: u32 = 32_000;

#[derive(Default)]
pub struct UnharnessedProvider;

impl UnharnessedProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait]
impl Provider for UnharnessedProvider {
    fn name(&self) -> &str {
        PROVIDER_ID
    }

    fn capabilities(&self, model: &ModelRef) -> Option<ModelCapabilities> {
        let listed = sinew_core::discovered::lookup(PROVIDER_ID, &model.name);
        let context_window = listed
            .as_ref()
            .and_then(|model| model.context_window)
            .unwrap_or(DEFAULT_WINDOW);
        Some(ModelCapabilities {
            model: model.clone(),
            context_window,
            preferred_window: context_window,
            max_output_tokens: listed
                .as_ref()
                .and_then(|model| model.max_output_tokens)
                .unwrap_or(DEFAULT_MAX_OUTPUT),
            supports_thinking: true,
            visible_thinking: true,
            supports_tools: true,
            supports_images: listed
                .and_then(|model| model.supports_images)
                .unwrap_or(true),
            effort_mode: EffortMode::Tier,
        })
    }

    async fn estimate_tokens(&self, request: ProviderRequest) -> Result<TokenEstimate> {
        let chars: usize = request
            .transcript
            .iter()
            .flat_map(|message| &message.parts)
            .map(|part| serde_json::to_string(part).map_or(0, |text| text.len()))
            .sum::<usize>()
            + request.system_prompt.as_deref().map_or(0, str::len);
        Ok(TokenEstimate {
            input_tokens: (chars / 4) as u32,
            exact: false,
        })
    }

    async fn stream(&self, _request: ProviderRequest) -> Result<ProviderStream> {
        Err(AppError::Unsupported(
            "Unharnessed runs its own turns and compacts its own sessions".into(),
        ))
    }
}
