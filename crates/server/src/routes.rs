//! The local API, used by the web app on this computer and by goaal.app once it is paired:
//!
//!   GET  info                    { app, version, apiVersion, paired }
//!   GET  settings                { open, hostedUrl, name? }
//!   PUT  settings                { open }
//!   GET  workspace               { revision, workspace }
//!   PUT  workspace               { revision, workspace, changes? } or { revision, restore: { goalId, version } }
//!                                  -> the saved workspace (409: someone saved first, with what is saved)
//!   GET  goal-history            ?goalId&version? -> the versions of a goal, or one of them
//!   GET  chats                   ?goalId&limit&post&search -> the agent chats of a goal: all messages, or
//!                                  the newest `limit`, with `post` and its replies, or those with all
//!                                  the words of `search`
//!   POST chats                   { goalId, sendBack } -> { reopened }: a task went back from Review
//!   GET  work                    ?goalId -> { work }: who works on the goal's tasks now
//!   POST attachments             image bytes -> { sha256, size }
//!   GET  attachments/:sha256     the image
//!   GET  shares                  the shared goals of this computer
//!   POST shares                  { action, ... }: see `share_action`
//!
//! Installed copies and goaal.app update at different times. Keep these addresses and answers
//! working, and raise API_VERSION (settings.rs) when goaal.app must know about a change.
//!
//! Served by app.rs itself: events (a stream), pair, and the web app's files.
use goaal_base::{Json, Object, Text, object};
use goaal_store::{AttachmentStore, Changes, Error, Swap, image_mime, is_safe_id, tab, valid_workspace};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::{Method, StatusCode};
use url::Url;

use crate::app::{App, blocking};
use crate::files::resolve;
use crate::http::{self, BodyError, Reply, read_body};
use crate::parts::{self, HistoryPage, NOT_PORTED, PartError, ShareAction};
use crate::settings::API_VERSION;

/// The largest body each kind of request may have.
const MAX_SMALL_BODY: usize = 4096;
const MAX_SHARE_BODY: usize = 16 * 1024;
/// MAX_WORKSPACE_BYTES and MAX_IMAGE_BYTES in shared/attachments.ts.
const MAX_WORKSPACE_BYTES: usize = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 1024 * 1024;

/// How the request came in, as checked by app.rs.
#[derive(Clone, Copy)]
pub struct Caller {
    /// This computer's own page, or the hosted site with a pairing token.
    pub paired: bool,
    /// The hosted site with a pairing token: it may write although it is another site.
    pub trusted: bool,
}

/// Why a request got no result.
pub enum Stop {
    /// Said to the client as it is.
    Say(StatusCode, String),
    /// Not expected. The details go to the log only, and the client gets the message of the route.
    Failed(String),
}

type Answer = Result<Reply, Stop>;

impl From<Error> for Stop {
    fn from(error: Error) -> Self {
        Self::Failed(error.message)
    }
}

impl From<PartError> for Stop {
    fn from(error: PartError) -> Self {
        match error {
            PartError::NotPorted => Self::Say(StatusCode::NOT_IMPLEMENTED, NOT_PORTED.into()),
            PartError::Failed(error) => error.into(),
        }
    }
}

fn say(status: StatusCode, message: &str) -> Stop {
    Stop::Say(status, message.into())
}

fn bad(message: &str) -> Stop {
    say(StatusCode::BAD_REQUEST, message)
}

/// A result is sent as it is, and an error as { error }: goaal.app and older versions read this shape.
fn answer(status: StatusCode, value: &Json) -> Reply {
    answer_text(status, value.to_string())
}

fn answer_text(status: StatusCode, text: String) -> Reply {
    let headers = [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")];
    http::reply(status, &headers, text)
}

fn passed(value: &Json) -> Reply {
    answer(StatusCode::OK, value)
}

fn refused(status: StatusCode, message: &str) -> Reply {
    answer(status, &object! { "error": message })
}

/// One request to a route.
struct Call<'a> {
    app: &'a App,
    url: Url,
    headers: &'a HeaderMap,
    caller: Caller,
    body: &'a mut Incoming,
}

/// Answers a request for an address that starts with /api/.
pub async fn handle(app: &App, method: &Method, target: &str, headers: &HeaderMap, body: &mut Incoming, caller: Caller) -> Reply {
    let Some(url) = resolve(target) else { return unexpected("api", "Goaal could not answer.", "The address is not valid.") };
    let path = url.path().to_owned();
    let Some(path) = path.strip_prefix("/api/") else { return refused(StatusCode::NOT_FOUND, "Not found.") };
    let parts: Vec<&str> = path.split('/').collect();
    let call = Call { app, url, headers, caller, body };
    const PLAIN: &str = "Goaal could not answer.";
    const WORKSPACE: &str = "Could not read or save the workspace file.";
    const IMAGE: &str = "Could not read or save the image.";
    // What goes wrong here, for the user, or what a path answers to a method it does not have.
    let (result, message) = match (parts.as_slice(), method.as_str()) {
        (["info"], _) => (Ok(call.info()), PLAIN),
        (["settings"], "GET") => (call.read_settings().await, PLAIN),
        (["settings"], "PUT") => (call.save_settings().await, PLAIN),
        (["settings"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET or PUT."),
        (["workspace"], "GET") => (call.read_workspace().await, WORKSPACE),
        (["workspace"], "PUT") => (call.save_workspace().await, WORKSPACE),
        (["workspace"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET or PUT."),
        (["goal-history"], "GET") => (call.goal_history().await, "Could not read this goal version."),
        (["goal-history"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET."),
        (["chats"], "GET") => (call.chats().await, "Could not read the chats on this computer."),
        (["chats"], "POST") => (call.send_back().await, "Could not reopen the chat."),
        (["chats"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET or POST."),
        (["work"], "GET") => (call.work().await, "Could not read the work on this computer."),
        (["work"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET."),
        (["attachments"], "POST") => (call.save_image().await, IMAGE),
        (["attachments"], "GET" | "HEAD") => (call.read_image("", method).await, IMAGE),
        (["attachments", sha256], "GET" | "HEAD") => (call.read_image(sha256, method).await, IMAGE),
        (["attachments"] | ["attachments", _], _) => {
            return refused(StatusCode::METHOD_NOT_ALLOWED, "Use POST /api/attachments or GET /api/attachments/<sha256>.");
        }
        (["shares"], "GET") => (call.share(ShareAction::Status).await, PLAIN),
        (["shares"], "POST") => (call.share_action().await, PLAIN),
        (["shares"], _) => return refused(StatusCode::METHOD_NOT_ALLOWED, "Use GET or POST."),
        _ => return refused(StatusCode::NOT_FOUND, "Not found."),
    };
    match result {
        Ok(reply) => reply,
        Err(Stop::Say(status, message)) => refused(status, &message),
        Err(Stop::Failed(error)) => unexpected(&format!("{method} /api/{}", parts[0]), message, &error),
    }
}

fn unexpected(route: &str, message: &str, error: &str) -> Reply {
    eprintln!("{route} failed: {error}");
    refused(StatusCode::INTERNAL_SERVER_ERROR, message)
}

/// Text from a request, or "" when it is missing, not text or too long.
fn text_of(value: &Json) -> String {
    value.as_text().filter(|text| text.length() <= 4096).map(Text::to_string).unwrap_or_default()
}

fn id_of(value: &Json) -> Option<String> {
    value.as_str().filter(|_| is_safe_id(value)).map(str::to_owned)
}

impl Call<'_> {
    /// Refuses requests from other pages, except the hosted Goaal site once it is paired. A page at
    /// http://127.0.0.1 is another site than http://localhost.
    fn same_origin(&self) -> Result<(), Stop> {
        let Some(origin) = http::header(self.headers, &header::ORIGIN).filter(|origin| !self.caller.trusted && !origin.is_empty()) else { return Ok(()) };
        let host = Url::parse(&origin).ok().map(|url| match (url.host_str().unwrap_or_default(), url.port()) {
            (host, Some(port)) => format!("{host}:{port}"),
            (host, None) => host.to_owned(),
        });
        if host != http::header(self.headers, &header::HOST) { Err(say(StatusCode::FORBIDDEN, "Origin not allowed.")) } else { Ok(()) }
    }

    fn content_type(&self) -> String {
        http::header(self.headers, &header::CONTENT_TYPE).unwrap_or_default()
    }

    fn require_json(&self) -> Result<(), Stop> {
        if self.content_type().starts_with("application/json") { Ok(()) } else { Err(say(StatusCode::UNSUPPORTED_MEDIA_TYPE, "JSON required.")) }
    }

    async fn bytes(&mut self, most: usize, too_large: &str) -> Result<Vec<u8>, Stop> {
        read_body(self.body, most).await.map_err(|error| match error {
            BodyError::TooLarge => say(StatusCode::PAYLOAD_TOO_LARGE, too_large),
            BodyError::CutOff => Stop::Failed(error.to_string()),
        })
    }

    /// The JSON body. JSON that is not an object counts as an empty one, so that the checks after this
    /// one answer what is missing.
    async fn json(&mut self, most: usize, too_large: &str) -> Result<Object, Stop> {
        let bytes = self.bytes(most, too_large).await?;
        // A whole workspace takes a while to read.
        let value = blocking(move || Ok(http::decode(&bytes).parse::<Json>().ok())).await?;
        match value {
            Some(Json::Object(body)) => Ok(body),
            Some(_) => Ok(Object::new()),
            None => Err(bad("Invalid JSON.")),
        }
    }

    fn query(&self, name: &str) -> Option<String> {
        self.url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
    }

    fn info(&self) -> Reply {
        passed(&object! { "app": "goaal", "version": self.app.version, "apiVersion": API_VERSION, "paired": self.caller.paired })
    }

    async fn read_settings(self) -> Answer {
        let settings = self.app.settings.clone();
        Ok(passed(&self.app.storage.run(move |repository| settings.read(&*repository.rules()?)).await?))
    }

    /// The hosted address is not changeable from a web page, only from the CLI.
    async fn save_settings(mut self) -> Answer {
        let bytes = self.bytes(MAX_SMALL_BODY, "Request too large.").await?;
        let text = http::decode(&bytes);
        let body: Json = if text.is_empty() { Json::Null } else { text.parse().map_err(|_| bad("Invalid JSON."))? };
        let open = body["open"].as_str().filter(|open| matches!(*open, "local" | "hosted")).ok_or_else(|| bad("open must be local or hosted."))?;
        let change: Object = [("open", open)].into_iter().collect();
        let settings = self.app.settings.clone();
        Ok(passed(&self.app.storage.run(move |repository| settings.write(change, &*repository.rules()?)).await?))
    }

    async fn read_workspace(self) -> Answer {
        let text = self
            .app
            .storage
            .run(|repository| {
                let saved = repository.read()?;
                Ok(object! { "revision": saved.revision, "workspace": saved.workspace }.to_string())
            })
            .await?;
        Ok(answer_text(StatusCode::OK, text))
    }

    async fn save_workspace(mut self) -> Answer {
        self.same_origin()?;
        self.require_json()?;
        let mut body = self.json(MAX_WORKSPACE_BYTES, "Workspace exceeds 32 MB.").await?;
        let revision = body.get("revision").and_then(Json::as_integer);
        if let Some(restore) = body.get("restore") {
            let (Some(revision), Some(goal_id), Some(version)) = (revision, id_of(&restore["goalId"]), id_of(&restore["version"])) else {
                return Err(bad("Invalid restore request."));
            };
            return self.restore(revision, goal_id, version).await;
        }
        let (Some(revision), Some(workspace)) = (revision, body.remove("workspace")) else { return Err(bad("Invalid workspace.")) };
        // Lets a save from an older revision succeed when nobody else changed those goals.
        let changes = body.get("changes").and_then(|changes| {
            let goals = changes["goals"].as_list()?.iter().map(id_of).collect::<Option<Vec<_>>>()?;
            Some(Changes { goals, order: changes["order"].is_truthy() })
        });
        let saved = self.app.storage.run(move |repository| {
            if !valid_workspace(&workspace, &*repository.rules()?)? {
                return Ok(None);
            }
            Ok(Some(match repository.compare_and_swap(revision, workspace, changes.as_ref())? {
                Swap::Saved(saved) => (StatusCode::OK, object! { "revision": saved.revision, "workspace": saved.workspace }.to_string()),
                Swap::Conflict(saved) => (StatusCode::CONFLICT, object! { "revision": saved.revision, "workspace": saved.workspace }.to_string()),
            }))
        });
        match saved.await {
            Ok(Some((status, text))) => Ok(answer_text(status, text)),
            Ok(None) => Err(bad("Invalid workspace.")),
            Err(error) if error.message.contains("exceeds 5 MB") => Err(Stop::Say(StatusCode::PAYLOAD_TOO_LARGE, error.message)),
            Err(error) => Err(error.into()),
        }
    }

    async fn restore(self, revision: i64, goal_id: String, version: String) -> Answer {
        let restored = self.app.storage.run(move |repository| {
            Ok(match repository.restore_goal(&goal_id, &version, revision)? {
                Some(saved) => (StatusCode::OK, object! { "workspace": saved.workspace, "revision": saved.revision }.to_string()),
                None => {
                    let saved = repository.read()?;
                    (StatusCode::CONFLICT, object! { "revision": saved.revision, "workspace": saved.workspace }.to_string())
                }
            })
        });
        let (status, text) = restored.await?;
        Ok(answer_text(status, text))
    }

    /// ?goalId, and ?version for one version of it.
    async fn goal_history(self) -> Answer {
        self.same_origin()?;
        let is_safe = |id: &String| is_safe_id(&id.into());
        let version = self.query("version");
        let goal_id = self.query("goalId").filter(is_safe).filter(|_| version.as_ref().is_none_or(is_safe)).ok_or_else(|| bad("Invalid ID."))?;
        let found = self.app.storage.run(move |repository| repository.goal_history(&goal_id, version.as_deref())).await?;
        found.map(|found| passed(&found)).ok_or_else(|| say(StatusCode::NOT_FOUND, "Goal or version not found."))
    }

    /// ?goalId&limit&post&search. A goal ID that no goal can have is answered like a goal without chats.
    fn chats_query(&self) -> Result<(Option<String>, HistoryPage), Stop> {
        let goal_id = self.query("goalId").filter(|id| !id.is_empty()).ok_or_else(|| bad("goalId is required."))?;
        let text = |name| self.query(name).map(|text| Text::from(text).trim().slice(0, 256).to_string()).filter(|text| !text.is_empty());
        let newest = match text("limit") {
            None => None,
            Some(limit) => Some(
                limit
                    .bytes()
                    .all(|byte| byte.is_ascii_digit())
                    .then(|| limit.parse().ok())
                    .flatten()
                    .filter(|limit| (1..=100_000).contains(limit))
                    .ok_or_else(|| bad("limit must be a number from 1 to 100000."))?,
            ),
        };
        let page = HistoryPage { newest, post: text("post"), search: text("search") };
        Ok((Some(goal_id).filter(|id| is_safe_id(&id.into())), page))
    }

    async fn chats(self) -> Answer {
        let (goal_id, page) = self.chats_query()?;
        let history = self.app.storage.run(move |repository| Ok(parts::chat_history(repository, goal_id.as_deref(), &page).map(|history| history.to_string())));
        Ok(answer_text(StatusCode::OK, history.await??))
    }

    async fn work(self) -> Answer {
        let (goal_id, _) = self.chats_query()?;
        let Some(goal_id) = goal_id else { return Ok(passed(&object! { "work": Json::List(Vec::new()) })) };
        let work = self.app.storage.run(move |repository| Ok(parts::goal_work(repository, &goal_id))).await??;
        Ok(passed(&object! { "work": work }))
    }

    /// The one chat change the app makes: the user sent a task back from Review, so the agent chat that
    /// finished it opens again. The app saves the task itself with the workspace.
    async fn send_back(mut self) -> Answer {
        self.same_origin()?;
        self.require_json()?;
        let body = Json::Object(self.json(MAX_SMALL_BODY, "Request too large.").await?);
        let (Some(goal_id), Some(task_id)) = (id_of(&body["goalId"]), id_of(&body["sendBack"])) else { return Err(bad("Invalid ID.")) };
        let reopened = self.app.storage.run(move |repository| {
            let workspace = repository.read()?.workspace.unwrap_or_default();
            // `usesReview` of the shared rules.
            if !tab(&workspace, &goal_id).is_some_and(|tab| tab["tree"]["reviewStep"].as_bool() == Some(true)) {
                return Ok(None);
            }
            Ok(Some(parts::reopen_chat(repository, &goal_id, &task_id)))
        });
        match reopened.await? {
            None => Err(say(StatusCode::CONFLICT, "This goal has no review step.")),
            Some(reopened) => Ok(passed(&object! { "reopened": reopened? })),
        }
    }

    async fn save_image(mut self) -> Answer {
        self.same_origin()?;
        if self.content_type() != "application/octet-stream" {
            return Err(say(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send image bytes as application/octet-stream."));
        }
        let bytes = self.bytes(MAX_IMAGE_BYTES, "Image is too large (1 MB maximum).").await?;
        if image_mime(&bytes).is_none() {
            return Err(bad("Unsupported image. Use PNG, JPEG, GIF, or WebP."));
        }
        let (size, folder) = (bytes.len(), self.app.directory.clone());
        let sha256 = blocking(move || AttachmentStore::new(&folder).save(&bytes)).await?;
        Ok(passed(&object! { "sha256": sha256, "size": size }))
    }

    async fn read_image(self, sha256: &str, method: &Method) -> Answer {
        let (sha256, folder) = (sha256.to_owned(), self.app.directory.clone());
        let Ok(bytes) = blocking(move || AttachmentStore::new(&folder).read(&sha256)).await else { return Err(say(StatusCode::NOT_FOUND, "Image not found.")) };
        let headers = [
            (header::CONTENT_TYPE, image_mime(&bytes).unwrap_or("application/octet-stream")),
            // The name is the content hash, so a stored image never changes.
            (header::CACHE_CONTROL, "private, max-age=31536000, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox"),
        ];
        let size = HeaderValue::from(bytes.len());
        let mut reply = http::reply(StatusCode::OK, &headers, if method == Method::HEAD { Bytes::new() } else { bytes.into() });
        reply.headers_mut().insert(header::CONTENT_LENGTH, size);
        Ok(reply)
    }

    /// `action` in the body of POST /api/shares.
    async fn share_action(mut self) -> Answer {
        self.same_origin()?;
        self.require_json()?;
        let body = Json::Object(self.json(MAX_SHARE_BODY, "Request too large.").await?);
        let text = |name: &str| text_of(&body[name]);
        let (tab_id, profile) = (text("tabId"), body.get("profile").cloned());
        let filled = |text: String| (!text.is_empty()).then_some(text);
        let action = match body["action"].as_str().unwrap_or_default() {
            "create" => ShareAction::Create { tab_id, relay: filled(text("relay")), chats: body["chats"].as_bool() != Some(false) },
            "chats" => {
                let on = body["on"].as_bool().ok_or_else(|| bad("Say whether chats are shared: on true or false."))?;
                ShareAction::Chats { tab_id, on }
            }
            "join" => ShareAction::Join { code: filled(text("code")).unwrap_or_else(|| text("link")), profile },
            "profile" => ShareAction::Profile { tab_id, profile },
            "stop" => ShareAction::Stop { tab_id },
            "leave" => ShareAction::Leave { tab_id },
            "members" => ShareAction::Members { tab_id },
            "remove" => {
                let member_id = filled(text("memberId")).ok_or_else(|| bad("Say which person to remove."))?;
                ShareAction::Remove { tab_id, member_id }
            }
            "dismiss" => ShareAction::Dismiss,
            _ => return Err(bad("Unknown action.")),
        };
        self.share(action).await
    }

    /// Sharing says what went wrong, such as a code that is not valid.
    async fn share(&self, action: ShareAction) -> Answer {
        self.app.sharing.ask(action).await.map(|done| passed(&done)).map_err(|error| match error {
            PartError::NotPorted => error.into(),
            PartError::Failed(error) => Stop::Say(StatusCode::BAD_REQUEST, error.message),
        })
    }
}
