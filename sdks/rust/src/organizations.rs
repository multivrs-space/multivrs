use reqwest::Method;
use serde_json::{Map, Value, json};

use crate::auth::{Auth, List, Page};
use crate::error::Result;

/// The organizations in your app. Everywhere, an `organization` is its id or
/// its slug. Answers are the API's own JSON.
pub struct Organizations<'a>(pub(crate) &'a Auth);

fn with(mut body: Value, name: &str, value: Option<&str>) -> Option<Value> {
    if let Some(value) = value {
        body[name] = value.into();
    }
    Some(body)
}

impl Organizations<'_> {
    async fn at<T: serde::de::DeserializeOwned>(
        &self,
        method: Method,
        parts: &[&str],
        body: Option<Value>,
    ) -> Result<T> {
        self.0
            .call(method, &[&["organizations"], parts].concat(), &[], body)
            .await
    }

    async fn all(&self, parts: &[&str]) -> Result<Vec<Value>> {
        Ok(self.at::<List<Value>>(Method::GET, parts, None).await?.data)
    }

    pub async fn list(&self, page: Page) -> Result<List<Value>> {
        self.0
            .call(Method::GET, &["organizations"], &page.query(), None)
            .await
    }

    pub async fn get(&self, organization: &str) -> Result<Value> {
        self.at(Method::GET, &[organization], None).await
    }

    /// `more` can hold `slug`, `image_url`, metadata, and `created_by`: the id
    /// of the user to make its first admin.
    pub async fn create(&self, name: &str, more: Map<String, Value>) -> Result<Value> {
        let mut body = more;
        body.insert("name".into(), name.into());
        self.at(Method::POST, &[], Some(body.into())).await
    }

    pub async fn update(&self, organization: &str, changes: Value) -> Result<Value> {
        self.at(Method::PATCH, &[organization], Some(changes)).await
    }

    pub async fn delete(&self, organization: &str) -> Result<()> {
        self.at(Method::DELETE, &[organization], None).await
    }

    pub async fn members(&self, organization: &str, page: Page) -> Result<List<Value>> {
        self.0
            .call(
                Method::GET,
                &["organizations", organization, "members"],
                &page.query(),
                None,
            )
            .await
    }

    /// Straight in, with no email. The role is `member` unless you say.
    pub async fn add_member(
        &self,
        organization: &str,
        user_id: &str,
        role: Option<&str>,
    ) -> Result<()> {
        let body = with(json!({ "user_id": user_id }), "role", role);
        self.at(Method::POST, &[organization, "members"], body)
            .await
    }

    pub async fn set_role(&self, organization: &str, user_id: &str, role: &str) -> Result<()> {
        self.at(
            Method::PATCH,
            &[organization, "members", user_id],
            Some(json!({ "role": role })),
        )
        .await
    }

    pub async fn remove_member(&self, organization: &str, user_id: &str) -> Result<()> {
        self.at(Method::DELETE, &[organization, "members", user_id], None)
            .await
    }

    pub async fn invitations(&self, organization: &str) -> Result<Vec<Value>> {
        self.all(&[organization, "invitations"]).await
    }

    /// Email people a link to join. `skipped` says who it left out, and why.
    pub async fn invite(
        &self,
        organization: &str,
        emails: &[&str],
        role: Option<&str>,
    ) -> Result<Value> {
        let body = with(json!({ "emails": emails }), "role", role);
        self.at(Method::POST, &[organization, "invitations"], body)
            .await
    }

    pub async fn revoke_invitation(&self, organization: &str, id: &str) -> Result<()> {
        self.at(Method::DELETE, &[organization, "invitations", id], None)
            .await
    }

    pub async fn domains(&self, organization: &str) -> Result<Vec<Value>> {
        self.all(&[organization, "domains"]).await
    }

    /// Needs a `domain`. Its `record` is what they add to their DNS before `verify_domain`.
    pub async fn add_domain(&self, organization: &str, domain: Value) -> Result<Value> {
        self.at(Method::POST, &[organization, "domains"], Some(domain))
            .await
    }

    pub async fn update_domain(
        &self,
        organization: &str,
        id: &str,
        changes: Value,
    ) -> Result<Value> {
        self.at(Method::PATCH, &[organization, "domains", id], Some(changes))
            .await
    }

    /// Look for its DNS record. An error until it's there.
    pub async fn verify_domain(&self, organization: &str, id: &str) -> Result<Value> {
        self.at(Method::POST, &[organization, "domains", id, "verify"], None)
            .await
    }

    pub async fn remove_domain(&self, organization: &str, id: &str) -> Result<()> {
        self.at(Method::DELETE, &[organization, "domains", id], None)
            .await
    }

    pub async fn teams(&self, organization: &str) -> Result<Vec<Value>> {
        self.all(&[organization, "teams"]).await
    }

    /// `slug` is what tokens call it, and never changes.
    pub async fn create_team(
        &self,
        organization: &str,
        name: &str,
        slug: Option<&str>,
    ) -> Result<Value> {
        let body = with(json!({ "name": name }), "slug", slug);
        self.at(Method::POST, &[organization, "teams"], body).await
    }

    pub async fn rename_team(&self, organization: &str, id: &str, name: &str) -> Result<Value> {
        self.at(
            Method::PATCH,
            &[organization, "teams", id],
            Some(json!({ "name": name })),
        )
        .await
    }

    pub async fn delete_team(&self, organization: &str, id: &str) -> Result<()> {
        self.at(Method::DELETE, &[organization, "teams", id], None)
            .await
    }

    pub async fn add_to_team(&self, organization: &str, id: &str, user_id: &str) -> Result<()> {
        self.at(
            Method::PUT,
            &[organization, "teams", id, "members", user_id],
            None,
        )
        .await
    }

    pub async fn remove_from_team(
        &self,
        organization: &str,
        id: &str,
        user_id: &str,
    ) -> Result<()> {
        self.at(
            Method::DELETE,
            &[organization, "teams", id, "members", user_id],
            None,
        )
        .await
    }
}
