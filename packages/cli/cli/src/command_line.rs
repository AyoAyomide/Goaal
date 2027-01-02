//! Reads the command line and prints help, as the commander library did for Goaal 1.5.
//! commands.json has the commands. It is changed by hand; `npm run build:website` puts it in the agent guide.
use goaal_base::{Json, Object};

const COMMANDS: &str = include_str!("commands.json");
/// The width of help when it doesn't go to a terminal.
const WIDTH: usize = 80;
const NARROWEST: usize = 40;

/// What to do with a command line.
#[derive(PartialEq)]
pub enum Outcome {
    Run(Call),
    /// Help, or the version.
    Show(String),
    /// Something is wrong with the command line. The text is complete.
    Wrong(String),
}

/// A command with everything it was given.
#[derive(PartialEq)]
pub struct Call {
    /// Such as `task add`. Empty for `goaal` on its own.
    pub path: String,
    /// One value for each argument in commands.json: text, a list, or null when it was left out.
    pub args: Vec<Json>,
    pub options: Object,
    pub global: Object,
}

struct Level<'a> {
    command: &'a Json,
    options: Object,
}

struct Reader<'a> {
    levels: Vec<Level<'a>>,
    version: &'a str,
    width: usize,
}

/// `args` are the words after the program's name.
pub fn read(args: &[String], version: &str, width: Option<usize>) -> Outcome {
    let root: Json = COMMANDS.parse().expect("commands.json is JSON");
    let mut reader = Reader { levels: Vec::new(), version, width: width.unwrap_or(WIDTH) };
    reader.enter(&root);
    match reader.command(Vec::new(), mark_member_id(args)) {
        Ok(call) => Outcome::Run(call),
        Err(outcome) => outcome,
    }
}

/// A member ID can start with a dash: `goaal share remove -Vx…` would read it as options. It gets a mark
/// before the command line is read, which `read_value` removes.
const MEMBER_MARK: &str = "member:";
fn mark_member_id(args: &[String]) -> Vec<String> {
    let share = args.iter().position(|arg| arg == "share");
    let remove = share.and_then(|share| args.iter().skip(share + 1).position(|arg| arg == "remove").map(|place| share + 1 + place));
    let end = args.iter().position(|arg| arg == "--").unwrap_or(args.len());
    let is_id = |arg: &str| arg.len() == 24 && arg.starts_with('-') && arg.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    let mark = |(index, arg): (usize, &String)| {
        if remove.is_some_and(|remove| index > remove) && index < end && is_id(arg) { format!("{MEMBER_MARK}{arg}") } else { arg.clone() }
    };
    args.iter().enumerate().map(mark).collect()
}

fn maybe_option(arg: &str) -> bool {
    arg.len() > 1 && arg.starts_with('-')
}

/// `^-(\d+|\d*\.\d+)([eE][+-]?\d+)?$`
fn is_negative_number(arg: &str) -> bool {
    let Some(rest) = arg.strip_prefix('-') else { return false };
    let is_digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let (number, exponent) = rest.split_once(['e', 'E']).map_or((rest, None), |(number, exponent)| (number, Some(exponent)));
    let is_number = match number.split_once('.') {
        Some((whole, part)) => (whole.is_empty() || is_digits(whole)) && is_digits(part),
        None => is_digits(number),
    };
    is_number && exponent.is_none_or(|exponent| is_digits(exponent.strip_prefix(['+', '-']).unwrap_or(exponent)))
}

fn text<'a>(value: &'a Json, name: &str) -> &'a str {
    value[name].as_str().unwrap_or_default()
}

fn find_command<'a>(command: &'a Json, name: &str) -> Option<&'a Json> {
    command["commands"].items().iter().find(|child| text(child, "name") == name || child["aliases"].items().iter().any(|alias| *alias == *name))
}

fn find_option<'a>(command: &'a Json, flag: &str) -> Option<&'a Json> {
    command["options"].items().iter().find(|option| option["short"] == *flag || option["long"] == *flag)
}

/// `Number(value)` for digits with at most one dot.
fn number(value: &str) -> f64 {
    value.parse().unwrap_or(f64::NAN)
}

/// The value of an option or argument in the form that the command wants.
fn read_value(reader: &str, value: &str, previous: Option<&Json>) -> Result<Json, Outcome> {
    let refuse = |message: &str| Err(Outcome::Wrong(format!("Error: {message}\n")));
    let is_digits = !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
    match reader {
        "port" if is_digits && (1.0..=65535.0).contains(&number(value)) => Ok(number(value).into()),
        "port" => refuse("Port must be a number from 1 to 65535."),
        "count" => {
            let has_digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
            let is_number = value.split_once('.').map_or(is_digits, |(whole, part)| has_digits(whole) && has_digits(part));
            if is_number && number(value).is_finite() { Ok(number(value).into()) } else { refuse("Use a positive number.") }
        }
        "revision" if is_digits && number(value) <= 9_007_199_254_740_991.0 => Ok(number(value).into()),
        "revision" => refuse("Revision must be a nonnegative safe integer."),
        // Only the port of the relay, which checks it.
        "number" => Ok(if value.trim().is_empty() { 0.0 } else { number(value.trim()) }.into()),
        "list" => Ok(value.split(',').map(|item| goaal_base::Text::from(item).trim()).filter(|item| !item.is_empty()).map(Json::Text).collect()),
        "collect" => Ok(previous.and_then(Json::as_list).unwrap_or_default().iter().cloned().chain([value.into()]).collect()),
        "member" => Ok(value.strip_prefix(MEMBER_MARK).unwrap_or(value).into()),
        "" => Ok(value.into()),
        _ => unreachable!("commands.json names a reader that this file does not have: {reader}"),
    }
}

impl<'a> Reader<'a> {
    fn enter(&mut self, command: &'a Json) {
        let mut options = Object::new();
        for option in command["options"].items() {
            // `--no-open` alone means that open is on, unless it is given.
            let has_positive = || command["options"].items().iter().any(|other| other["name"] == option["name"] && !other["negate"].is_truthy());
            if let Some(default) = option.get("default") {
                options.set(text(option, "name"), default);
            } else if option["negate"].is_truthy() && !has_positive() {
                options.set(text(option, "name"), true);
            }
        }
        self.levels.push(Level { command, options });
    }

    fn here(&self) -> &'a Json {
        self.levels.last().expect("a command").command
    }

    /// Such as `goaal task add`.
    fn full_name(&self) -> String {
        self.levels.iter().map(|level| text(level.command, "name")).collect::<Vec<_>>().join(" ")
    }

    fn wrong(&self, message: &str) -> Outcome {
        let mut name = self.full_name();
        // `goaal task help` points to the help of `goaal task`.
        if self.levels.len() > 1 && text(self.here(), "name") == "help" {
            name.truncate(name.len() - " help".len());
        }
        Outcome::Wrong(format!("error: {message}\nRun {name} --help to see how to use it.\n"))
    }

    fn set(&mut self, option: &Json, value: Option<&str>) -> Result<(), Outcome> {
        let name = text(option, "name");
        if name == "version" {
            return Err(Outcome::Show(format!("{}\n", self.version)));
        }
        let options = &mut self.levels.last_mut().expect("a command").options;
        let value = match value {
            Some(value) => read_value(text(option, "read"), value, options.get(name))?,
            None => (!option["negate"].is_truthy()).into(),
        };
        options.set(name, value);
        Ok(())
    }

    /// Takes the options of this command out of `args`. The rest is split in words, and everything from
    /// the first unknown option on, which a command further on may know.
    fn options(&mut self, args: Vec<String>) -> Result<(Vec<String>, Vec<String>), Outcome> {
        let command = self.here();
        let is_leaf = command["commands"].items().is_empty();
        let (mut words, mut unknown) = (Vec::new(), Vec::new());
        let mut seen_unknown = false;
        let mut args = args.into_iter();
        let mut group: Option<String> = None;
        while let Some(arg) = group.take().or_else(|| args.next()) {
            if arg == "--" {
                if seen_unknown {
                    unknown.push(arg);
                }
                if seen_unknown { &mut unknown } else { &mut words }.extend(args);
                break;
            }
            if maybe_option(&arg)
                && let Some(option) = find_option(command, &arg)
            {
                if option["value"].is_truthy() {
                    let Some(value) = args.next() else { return Err(self.wrong(&format!("option '{}' argument missing", text(option, "flags")))) };
                    self.set(option, Some(&value))?;
                } else {
                    self.set(option, None)?;
                }
                continue;
            }
            // Short options written together, such as -yh, or one with its value.
            let second = arg.char_indices().nth(2).map(|(at, _)| at);
            if let Some(at) = second.filter(|_| arg.starts_with('-') && !arg.starts_with("--"))
                && let Some(option) = find_option(command, &arg[..at])
            {
                if option["value"].is_truthy() {
                    self.set(option, Some(&arg[at..]))?;
                } else {
                    self.set(option, None)?;
                    group = Some(format!("-{}", &arg[at..]));
                }
                continue;
            }
            if arg.starts_with("--")
                && let Some((flag, value)) = arg.split_once('=')
                && let Some(option) = find_option(command, flag).filter(|option| option["value"].is_truthy())
            {
                self.set(option, Some(value))?;
                continue;
            }
            seen_unknown |= maybe_option(&arg) && !(is_leaf && is_negative_number(&arg));
            if seen_unknown { &mut unknown } else { &mut words }.push(arg);
        }
        Ok((words, unknown))
    }

    fn command(&mut self, mut words: Vec<String>, rest: Vec<String>) -> Result<Call, Outcome> {
        let command = self.here();
        let (more, unknown) = self.options(rest)?;
        words.extend(more);
        if let Some(child) = words.first().and_then(|name| find_command(command, name)) {
            words.remove(0);
            self.enter(child);
            return self.command(words, unknown);
        }
        if unknown.iter().any(|arg| arg == "-h" || arg == "--help") {
            return Err(Outcome::Show(self.help()));
        }
        for option in command["options"].items().iter().filter(|option| option["mandatory"].is_truthy()) {
            if self.levels.last().is_some_and(|level| level.options.get(text(option, "name")).is_none()) {
                return Err(self.wrong(&format!("required option '{}' not specified", text(option, "flags"))));
            }
        }
        if let Some(flag) = unknown.first() {
            return Err(self.wrong(&format!("unknown option '{flag}'{}", self.similar_options(flag))));
        }
        if !command["commands"].items().is_empty() {
            return match words.first() {
                Some(name) => Err(self.unknown_command(command, name)),
                // `goaal` on its own opens the app. A group on its own, such as `goaal task`, shows its help,
                // unless it is a command too, such as `goaal workspace`.
                None if self.levels.len() == 1 || command["runs_alone"].is_truthy() => self.call(Vec::new()),
                None => Err(Outcome::Show(self.help())),
            };
        }
        if text(command, "name") == "help" {
            self.levels.pop();
            for name in &words {
                match find_command(self.here(), name) {
                    Some(child) => self.enter(child),
                    None => return Err(self.unknown_command(self.here(), name)),
                }
            }
            return Err(Outcome::Show(self.help()));
        }
        let args = self.arguments(words)?;
        self.call(args)
    }

    fn call(&mut self, args: Vec<Json>) -> Result<Call, Outcome> {
        let path = self.levels[1..].iter().map(|level| text(level.command, "name")).collect::<Vec<_>>().join(" ");
        let options = if self.levels.len() > 1 { self.levels.pop().map(|level| level.options) } else { None };
        Ok(Call { path, args, options: options.unwrap_or_default(), global: std::mem::take(&mut self.levels[0].options) })
    }

    fn arguments(&self, words: Vec<String>) -> Result<Vec<Json>, Outcome> {
        let command = self.here();
        let wanted = command["arguments"].items();
        if let Some(missing) = wanted.iter().skip(words.len()).find(|argument| argument["required"].is_truthy()) {
            return Err(self.wrong(&format!("missing required argument '{}'", text(missing, "name"))));
        }
        let is_variadic = wanted.last().is_some_and(|last| last["variadic"].is_truthy());
        if words.len() > wanted.len() && !is_variadic {
            let (expected, received) = (wanted.len(), words.len());
            let plural = if expected == 1 { "" } else { "s" };
            return Err(self.wrong(&format!(
                "too many arguments for '{}'. Expected {expected} argument{plural} but got {received}: {}.",
                text(command, "name"),
                words.join(", ")
            )));
        }
        let value = |(index, argument): (usize, &Json)| match words.get(index) {
            _ if argument["variadic"].is_truthy() => Ok(words.iter().skip(index).map(Json::from).collect()),
            Some(word) => read_value(text(argument, "read"), word, None),
            None => Ok(Json::Null),
        };
        wanted.iter().enumerate().map(value).collect()
    }

    fn unknown_command(&self, command: &Json, name: &str) -> Outcome {
        let mut names = Vec::new();
        for child in visible_commands(command) {
            names.push(text(child, "name"));
            names.extend(child["aliases"].items().first().and_then(Json::as_str));
        }
        self.wrong(&format!("unknown command '{name}'{}", suggest(name, &names, "")))
    }

    fn similar_options(&self, flag: &str) -> String {
        let Some(name) = flag.strip_prefix("--") else { return String::new() };
        let mut names = Vec::new();
        for level in self.levels.iter().rev() {
            names.extend(level.command["options"].items().iter().filter_map(|option| option["long"].as_str()?.strip_prefix("--")));
            names.push("help");
        }
        suggest(name, &names, "--")
    }

    fn help(&self) -> String {
        let command = self.here();
        let options: Vec<(&str, String)> = command["options"]
            .items()
            .iter()
            .map(|option| (text(option, "flags"), option_description(option)))
            .chain([("-h, --help", "Show this help".to_owned())])
            .collect();
        let children: Vec<(&Json, String)> = visible_commands(command).map(|child| (child, command_term(child))).collect();
        let term_width = options.iter().map(|(term, _)| width(term)).chain(children.iter().map(|(_, term)| width(term))).max().unwrap_or(0);

        let alias = command["aliases"].items().first().and_then(Json::as_str).map(|alias| format!("|{alias}")).unwrap_or_default();
        let mut lines = vec![format!("Usage: {}{alias} {}", self.full_name(), text(command, "usage")), String::new()];
        lines.extend([wrap(text(command, "description"), self.width), String::new()]);
        let item = |term: &str, description: &str| {
            let left = self.width.saturating_sub(term_width + 4);
            let description = if left < NARROWEST { description.to_owned() } else { wrap(description, left) };
            let indent = format!("\n{}", " ".repeat(if left < NARROWEST { 2 } else { term_width + 4 }));
            format!("  {term}{}  {}", " ".repeat(term_width - width(term)), description.replace('\n', &indent))
        };
        lines.push("Options:".into());
        lines.extend(options.iter().map(|(term, description)| item(term, description)));
        lines.push(String::new());
        // Groups in the order in which the commands name them, also hidden commands.
        let group_of = |child: &Json| child["group"].as_str().unwrap_or("Commands:").to_owned();
        let mut groups: Vec<String> = Vec::new();
        for group in command["commands"].items().iter().map(group_of) {
            if !groups.contains(&group) {
                groups.push(group);
            }
        }
        for group in groups {
            let mut members = children.iter().filter(|(child, _)| group_of(child) == group).peekable();
            if members.peek().is_none() {
                continue;
            }
            lines.push(group.clone());
            lines.extend(members.map(|(child, term)| item(term, child["summary"].as_str().unwrap_or(text(child, "description")))));
            lines.push(String::new());
        }
        lines.join("\n") + text(command, "after")
    }
}

fn visible_commands(command: &Json) -> impl Iterator<Item = &Json> {
    command["commands"].items().iter().filter(|child| !child["hidden"].is_truthy())
}

fn width(text: &str) -> usize {
    text.encode_utf16().count()
}

fn command_term(command: &Json) -> String {
    let mut term = text(command, "name").to_owned();
    if let Some(alias) = command["aliases"].items().first().and_then(Json::as_str) {
        term += &format!("|{alias}");
    }
    if !command["options"].items().is_empty() {
        term += " [options]";
    }
    for argument in command["arguments"].items() {
        let dots = if argument["variadic"].is_truthy() { "..." } else { "" };
        let name = text(argument, "name");
        term += &if argument["required"].is_truthy() { format!(" <{name}{dots}>") } else { format!(" [{name}{dots}]") };
    }
    term
}

fn option_description(option: &Json) -> String {
    let description = text(option, "description");
    match option.get("default").filter(|_| option["value"].is_truthy()) {
        Some(default) => format!("{description} (default: {default})"),
        None => description.to_owned(),
    }
}

/// Breaks lines at spaces, so that none is longer than `longest` if that is possible.
fn wrap(text: &str, longest: usize) -> String {
    if longest < NARROWEST {
        return text.to_owned();
    }
    let mut lines = Vec::new();
    for line in text.lines() {
        let mut current = String::new();
        let mut rest = line.trim_end();
        while !rest.is_empty() {
            // The next word, with the spaces before it.
            let start = rest.len() - rest.trim_start().len();
            let end = rest[start..].find(char::is_whitespace).map_or(rest.len(), |at| start + at);
            let (chunk, after) = rest.split_at(end);
            if !current.is_empty() && width(&current) + width(chunk) > longest {
                lines.push(std::mem::take(&mut current));
                current.push_str(chunk.trim_start());
            } else {
                current.push_str(chunk);
            }
            rest = after;
        }
        lines.push(current);
    }
    lines.join("\n")
}

fn suggest(word: &str, names: &[&str], prefix: &str) -> String {
    let units = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    let word = units(word);
    let mut best = 3;
    let mut similar: Vec<&str> = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    for name in names {
        if seen.contains(name) || name.len() <= 1 {
            continue;
        }
        seen.push(name);
        let other = units(name);
        let distance = edits(&word, &other);
        let length = word.len().max(other.len());
        if (length - distance) as f64 / length as f64 <= 0.4 {
            continue;
        }
        if distance < best {
            best = distance;
            similar = vec![name];
        } else if distance == best {
            similar.push(name);
        }
    }
    similar.sort_unstable();
    let similar: Vec<String> = similar.iter().map(|name| format!("{prefix}{name}")).collect();
    match similar.as_slice() {
        [] => String::new(),
        [one] => format!("\n(Did you mean {one}?)"),
        many => format!("\n(Did you mean one of {}?)", many.join(", ")),
    }
}

/// How many letters to add, remove, change or swap to get from one word to the other.
fn edits(a: &[u16], b: &[u16]) -> usize {
    if a.len().abs_diff(b.len()) > 3 {
        return a.len().max(b.len());
    }
    let mut table = vec![vec![0; b.len() + 1]; a.len() + 1];
    for (i, row) in table.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in table[0].iter_mut().enumerate() {
        *cell = j;
    }
    for j in 1..=b.len() {
        for i in 1..=a.len() {
            let change = usize::from(a[i - 1] != b[j - 1]);
            table[i][j] = (table[i - 1][j] + 1).min(table[i][j - 1] + 1).min(table[i - 1][j - 1] + change);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                table[i][j] = table[i][j].min(table[i - 2][j - 2] + 1);
            }
        }
    }
    table[a.len()][b.len()]
}

#[cfg(test)]
mod tests {
    use goaal_base::object;

    use super::*;

    /// The answers that commander gave for the same command lines. Change them by hand when a command changes.
    #[test]
    fn reads_the_command_line_like_commander() {
        let cases: Json = include_str!("../tests/command-lines.json").parse().unwrap();
        let mut different = Vec::new();
        for case in cases.items() {
            let line: Vec<String> = case["line"].items().iter().map(|arg| arg.as_str().unwrap().to_owned()).collect();
            let version =
                if case["out"].as_str().is_some_and(|out| out.starts_with(|first: char| first.is_ascii_digit())) { text(case, "out").trim() } else { "0" };
            let mine = match read(&line, version, None) {
                Outcome::Run(call) => {
                    object! { "ran": call.path, "args": call.args, "options": Json::Object(call.options), "global": Json::Object(call.global) }
                }
                Outcome::Show(out) => object! { "out": out },
                Outcome::Wrong(error) => object! { "error": error },
            };
            // Commander leaves out an argument that was not given, which JSON writes as null too.
            let theirs = if case.get("ran").is_some() {
                object! { "ran": &case["ran"], "args": &case["args"], "options": &case["options"], "global": &case["global"] }
            } else if text(case, "error").is_empty() {
                object! { "out": &case["out"] }
            } else {
                object! { "error": &case["error"] }
            };
            if !mine.same(&theirs) {
                different.push(format!("{line:?}\n  Rust:      {mine}\n  commander: {theirs}").chars().take(1400).collect::<String>());
            }
        }
        assert!(different.is_empty(), "{} of {} differ:\n{}", different.len(), cases.items().len(), different[..different.len().min(10)].join("\n"));
    }
}
