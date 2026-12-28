//! Runs the shared rules (packages/server/src/shared) in QuickJS, so that the web app, the relay
//! and this program all use one copy of the rules for merging, IDs, links, people and search.
//!
//! Values cross over as JSON text. It keeps the order of fields, and half an emoji (a lone
//! surrogate) stays an escape such as `\ud83d`, which a Rust string could not hold.
use std::cell::OnceCell;
use std::fmt::{self, Write as _};

use base64::Engine as _;
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use goaal_base::Json;
use rquickjs::function::Func;
use rquickjs::{CatchResultExt, CaughtError, Context, Ctx, Exception, Function, Runtime, TypedArray};

const RULES: &str = include_str!("../../generated/rules.js");
/// What the rules need from a browser or Node, and QuickJS does not have.
const HOST: &str = include_str!("host.js");
/// Room for a goal 100 levels deep, and less than the 2 MB that Rust gives a new thread.
const STACK_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleError(pub String);

impl fmt::Display for RuleError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.0)
    }
}

impl std::error::Error for RuleError {}

/// One JavaScript engine with the rules loaded. It stays on the thread that made it, and starts when a
/// rule is first asked: many calls need none.
pub struct Rules {
    context: OnceCell<Context>,
}

fn start() -> Result<Context, RuleError> {
    let runtime = Runtime::new().map_err(|error| RuleError(error.to_string()))?;
    runtime.set_max_stack_size(STACK_BYTES);
    let context = Context::full(&runtime).map_err(|error| RuleError(error.to_string()))?;
    context.with(|ctx| {
        let globals = ctx.globals();
        globals.set("goaalUtf8Encode", Func::from(utf8_encode)).catch(&ctx).map_err(message)?;
        globals.set("goaalUtf8Decode", Func::from(utf8_decode)).catch(&ctx).map_err(message)?;
        globals.set("atob", Func::from(atob)).catch(&ctx).map_err(message)?;
        globals.set("goaalRandomBytes", Func::from(random_bytes)).catch(&ctx).map_err(message)?;
        ctx.eval::<(), _>(HOST).catch(&ctx).map_err(message)
    })?;
    evaluate(&context, RULES)?;
    Ok(context)
}

fn evaluate(context: &Context, script: &str) -> Result<(), RuleError> {
    context.with(|ctx| ctx.eval::<(), _>(script).catch(&ctx).map_err(message))
}

impl Rules {
    pub fn new() -> Result<Self, RuleError> {
        Ok(Self { context: OnceCell::new() })
    }

    fn context(&self) -> Result<&Context, RuleError> {
        if self.context.get().is_none() {
            let _ = self.context.set(start()?);
        }
        Ok(self.context.get().expect("it was just set"))
    }

    /// Runs more JavaScript next to the rules. Never pass text from a goal here.
    pub fn load(&self, script: &str) -> Result<(), RuleError> {
        evaluate(self.context()?, script)
    }

    /// Asks a rule by its TypeScript name. No value (`undefined`) comes back as null.
    /// An error holds the message that the rule throws, ready to show.
    pub fn ask(&self, name: &str, args: &[&Json]) -> Result<Json, RuleError> {
        self.call(name, args, false)
    }

    /// The same for a rule that changes what it is given: `args` hold the changed values afterwards.
    pub fn change(&self, name: &str, args: &mut [&mut Json]) -> Result<Json, RuleError> {
        let given: Vec<&Json> = args.iter().map(|arg| &**arg).collect();
        let Json::List(answer) = self.call(name, &given, true)? else { return Err(RuleError(format!("{name} gave no answer."))) };
        let mut answer = answer.into_iter();
        let value = answer.next().unwrap_or_default();
        if let Some(Json::List(changed)) = answer.next() {
            for (arg, changed) in args.iter_mut().zip(changed) {
                **arg = changed;
            }
        }
        Ok(value)
    }

    fn call(&self, name: &str, args: &[&Json], keep: bool) -> Result<Json, RuleError> {
        let mut text = String::from("[");
        for (index, arg) in args.iter().enumerate() {
            let _ = write!(text, "{}{arg}", if index > 0 { "," } else { "" });
        }
        text.push(']');
        self.run("goaalCall", (name, text, keep))?.parse().map_err(|error: goaal_base::ParseError| RuleError(error.to_string()))
    }

    /// Calls a global function that returns text.
    pub fn run<A>(&self, function: &str, args: A) -> Result<String, RuleError>
    where
        A: for<'js> rquickjs::function::IntoArgs<'js>,
    {
        self.context()?.with(|ctx| {
            let function: Function = ctx.globals().get(function).catch(&ctx).map_err(message)?;
            function.call::<_, String>(args).catch(&ctx).map_err(message)
        })
    }
}

fn message(error: CaughtError<'_>) -> RuleError {
    RuleError(match error {
        // `message()` gives nothing for text with half an emoji.
        CaughtError::Exception(exception) => {
            match exception.get::<_, rquickjs::String<'_>>("message").and_then(|text| text.to_cstring().map(|text| lossy(text.as_bytes()))) {
                Ok(text) => text,
                Err(_) => "A shared rule failed.".into(),
            }
        }
        other => other.to_string(),
    })
}

/// Half an emoji becomes U+FFFD, as in TextEncoder. QuickJS hands it over as three bytes that
/// start with ED A0 to ED BF, which no other character uses.
fn utf8_encode<'js>(ctx: Ctx<'js>, text: rquickjs::String<'js>) -> rquickjs::Result<TypedArray<'js, u8>> {
    let text = text.to_cstring()?;
    TypedArray::new(ctx, lossy(text.as_bytes()).into_bytes())
}

fn lossy(text: &[u8]) -> String {
    let mut bytes = text.to_vec();
    let mut at = 0;
    while at + 2 < bytes.len() {
        if bytes[at] == 0xed && bytes[at + 1] >= 0xa0 {
            bytes[at..at + 3].copy_from_slice("\u{fffd}".as_bytes());
            at += 3;
        } else {
            at += 1;
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn utf8_decode<'js>(ctx: Ctx<'js>, bytes: TypedArray<'js, u8>, fatal: bool, keep_bom: bool) -> rquickjs::Result<String> {
    // SAFETY: the bytes are only read here, before any JavaScript runs that could change or free them.
    #[allow(unsafe_code)]
    let bytes = unsafe { bytes.as_bytes() }.unwrap_or_default();
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) if fatal => return Err(Exception::throw_type(&ctx, "The encoded data was not valid for encoding utf-8")),
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
    };
    Ok(if keep_bom { text } else { text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text) })
}

/// As browsers do it: white space is skipped, `=` may be left out, and unused bits are ignored.
fn atob(ctx: Ctx<'_>, text: String) -> rquickjs::Result<String> {
    const FORGIVING: GeneralPurpose = GeneralPurpose::new(
        &alphabet::STANDARD,
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true),
    );
    let text: String = text.chars().filter(|character| !matches!(character, ' ' | '\t' | '\n' | '\r' | '\u{c}')).collect();
    // Padding only counts when it completes a group of four.
    let valid = !text.contains('=') || text.len().is_multiple_of(4);
    match FORGIVING.decode(&text) {
        Ok(bytes) if valid => Ok(bytes.into_iter().map(char::from).collect()),
        _ => Err(Exception::throw_message(&ctx, "The string to be decoded is not correctly encoded.")),
    }
}

fn random_bytes(ctx: Ctx<'_>, count: usize) -> rquickjs::Result<Vec<u8>> {
    let mut bytes = vec![0; count];
    getrandom::fill(&mut bytes).map_err(|_| Exception::throw_message(&ctx, "This computer gave no random numbers."))?;
    Ok(bytes)
}
