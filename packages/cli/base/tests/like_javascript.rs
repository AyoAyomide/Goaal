//! JSON and text must come out as JavaScript writes them. Node.js wrote the answers here.
use goaal_base::{Json, Text, list, object};

#[test]
fn json_comes_out_as_javascript_writes_it() {
    let answers = [
        (
            r#"{"b":1,"a":2,"10":3,"9":4,"01":5,"4294967295":6,"-1":7,"0":8}"#,
            r#"{"0":8,"9":4,"10":3,"b":1,"a":2,"01":5,"4294967295":6,"-1":7}"#,
            "{\n  \"0\": 8,\n  \"9\": 4,\n  \"10\": 3,\n  \"b\": 1,\n  \"a\": 2,\n  \"01\": 5,\n  \"4294967295\": 6,\n  \"-1\": 7\n}",
        ),
        (r#"{"a":1,"b":2,"a":3}"#, r#"{"a":3,"b":2}"#, "{\n  \"a\": 3,\n  \"b\": 2\n}"),
        (
            r#"[0,-0,1.0,1e21,1e-7,123456789012345680000,0.1,5e-324,1.7976931348623157e308,1e999,100,1E2,2.50]"#,
            r#"[0,0,1,1e+21,1e-7,123456789012345680000,0.1,5e-324,1.7976931348623157e+308,null,100,100,2.5]"#,
            "[\n  0,\n  0,\n  1,\n  1e+21,\n  1e-7,\n  123456789012345680000,\n  0.1,\n  5e-324,\n  1.7976931348623157e+308,\n  null,\n  100,\n  100,\n  2.5\n]",
        ),
        (
            r#"["\ud83d","\ude00","\ud83d\ude00","👍","\ude00\ud83d","\ud83dx","a\u0000b","\u001f\u007f\u2028","\/\b\f\n\r\t\"\\"]"#,
            r#"["\ud83d","\ude00","😀","👍","\ude00\ud83d","\ud83dx","a\u0000b","\u001f ","/\b\f\n\r\t\"\\"]"#,
            "[\n  \"\\ud83d\",\n  \"\\ude00\",\n  \"😀\",\n  \"👍\",\n  \"\\ude00\\ud83d\",\n  \"\\ud83dx\",\n  \"a\\u0000b\",\n  \"\\u001f \",\n  \"/\\b\\f\\n\\r\\t\\\"\\\\\"\n]",
        ),
        (r#"  [ ] "#, r#"[]"#, r#"[]"#),
        (
            r#"{"empty":{},"list":[],"deep":[[{"x":[null,true,false]}]]}"#,
            r#"{"empty":{},"list":[],"deep":[[{"x":[null,true,false]}]]}"#,
            "{\n  \"empty\": {},\n  \"list\": [],\n  \"deep\": [\n    [\n      {\n        \"x\": [\n          null,\n          true,\n          false\n        ]\n      }\n    ]\n  ]\n}",
        ),
        ("\"\u{feff}mark\"", "\"\u{feff}mark\"", "\"\u{feff}mark\""),
    ];
    for (text, short, pretty) in answers {
        let ours: Json = text.parse().unwrap();
        assert_eq!(ours.to_string(), short);
        assert_eq!(ours.to_pretty(), pretty);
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
