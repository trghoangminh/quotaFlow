pub mod claude;
pub mod codex;

use async_trait::async_trait;
use reqwest::Client;

use crate::models::QuotaSnapshot;

#[async_trait]
pub trait QuotaProvider: Send + Sync {
    async fn fetch(&self, client: &Client, force_api: bool) -> QuotaSnapshot;
}
