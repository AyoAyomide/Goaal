//! JSON, text and times must come out as JavaScript writes them. QuickJS is the judge.
use goaal_base::{Json, Text, list, object, time};
use goaal_rules::Rules;

fn javascript(script: &str, function: &str, input: &str) -> String {
    let rules = Rules::new().unwrap();
    rules.load(script).unwrap();
    rules.run(function, (input,)).unwrap()
}

#[test]
fn json_comes_out_as_javascript_writes_it() {
    let texts = [
        r#"{"b":1,"a":2,"10":3,"9":4,"01":5,"4294967295":6,"-1":7,"0":8}"#,
        r#"{"a":1,"b":2,"a":3}"#,
        "[0,-0,1.0,1e21,1e-7,123456789012345680000,0.1,5e-324,1.7976931348623157e308,1e999,100,1E2,2.50]",
        r#"["\ud83d","\ude00","\ud83d\ude00","👍","\ude00\ud83d","\ud83dx","a\u0000b","\u001f\u007f\u2028","\/\b\f\n\r\t\"\\"]"#,
        "  [ ] ",
        r#"{"empty":{},"list":[],"deep":[[{"x":[null,true,false]}]]}"#,
        "\"\u{feff}mark\"",
    ];
    for text in texts {
        let ours: Json = text.parse().unwrap();
        assert_eq!(ours.to_string(), javascript("globalThis.t = x => JSON.stringify(JSON.parse(x))", "t", text));
        assert_eq!(ours.to_pretty(), javascript("globalThis.t = x => JSON.stringify(JSON.parse(x), null, 2)", "t", text));
    }
}

#[test]
fn broken_json_is_refused() {
    for text in
        ["", "{", "[1,]", "{\"a\":1,}", "01", "1.", ".5", "+1", "'a'", "\"\n\"", "\"\\x\"", "\"\\u12g4\"", "nul", "[1] 2", "\u{feff}{}", "\"a", "{a:1}", "NaN"]
    {
        assert!(text.parse::<Json>().is_err(), "{text:?} was read");
    }
    assert!("[".repeat(100_000).parse::<Json>().is_err());
}

#[test]
fn text_counts_and_cuts_as_javascript_does() {
    let text = Text::from("a👍é日");
    assert_eq!((text.length(), text.byte_length()), (5, 10));
    assert_eq!(text.slice(0, 2).as_str(), None);
    assert_eq!(text.slice(0, 2).to_lossy(), "a\u{fffd}");
    assert!(!text.slice(0, 2).is_plain());
    let mut joined = text.slice(0, 2);
    joined.push_unit(text.utf16().nth(2).unwrap());
    assert_eq!(joined, "a👍");
    // By UTF-16 units, an emoji sorts before U+FFFD. By character it would come after.
    let (thumb, other) = (Text::from("👍"), Text::from("\u{fffd}"));
    assert!(thumb < other);
}

#[test]
fn objects_keep_their_order() {
    let mut value = object! { "id": "x", "gone"?: None::<bool>, "done"?: Some(true), "n": 3, "list": list![1, "two"] };
    assert_eq!(value.to_string(), r#"{"id":"x","done":true,"n":3,"list":[1,"two"]}"#);
    value.set("id", "y");
    value.remove("n");
    assert_eq!(value.to_string(), r#"{"id":"y","done":true,"list":[1,"two"]}"#);
    let other = object! { "list": list![1, "two"], "done": true, "id": "y" };
    assert!(value.same(&other) && value != other);
}

#[test]
fn times_match_javascript() {
    for text in [
        "2026-01-02T03:04:05.678Z",
        "2024-02-29T23:59:59.999Z",
        "1969-12-31T23:59:59.001Z",
        "2000-03-01T00:00:00Z",
        "2026-12-27",
        "2026-05-06T07:08+02:30",
        "2026-05-06T07:08:09.1-05:00",
        "2026-01-01T24:00:00Z",
        "0001-01-01T00:00:00.000Z",
    ] {
        let millis = time::parse(text).unwrap();
        assert_eq!(
            format!("{millis} {}", time::iso(millis)),
            javascript("globalThis.t = x => `${Date.parse(x)} ${new Date(x).toISOString()}`", "t", text),
            "{text}"
        );
    }
    for millis in [253_402_300_800_000_i64, 8_640_000_000_000_000, -62_167_219_200_001, -8_640_000_000_000_000] {
        assert_eq!(time::iso(millis), javascript("globalThis.t = x => new Date(Number(x)).toISOString()", "t", &millis.to_string()));
    }
    for text in ["", "today", "2026-13-01", "2026-02-30", "2026-1-2", "2026-01-02T", "2026-01-02T25:00Z", "2026-01-02T03:04:05.Z"] {
        assert_eq!(time::parse(text), None, "{text}");
    }
}
