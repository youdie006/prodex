//! Inspect only JSON-RPC metadata; payloads stay borrowed and unmaterialized.
use serde_json::{json, value::RawValue, Value};
use std::collections::BTreeMap;

type Object<'a> = BTreeMap<String, &'a RawValue>;

fn object(line: &str) -> Option<Object<'_>> {
    // RawValue validates/skips with an iterative parser, so deeply nested
    // params do not hit Value's recursion limit or allocate a second payload.
    serde_json::from_str(line).ok()
}

pub(crate) fn envelope(line: &str) -> Option<Value> {
    let raw = object(line)?;
    let mut metadata = serde_json::Map::new();
    for key in ["id", "method"] {
        if let Some(value) = raw.get(key) {
            metadata.insert(
                key.into(),
                serde_json::from_str(value.get()).unwrap_or(Value::Null),
            );
        }
    }
    let list_changed = (|| {
        let result = object(raw.get("result")?.get())?;
        let capabilities = object(result.get("capabilities")?.get())?;
        let tools = object(capabilities.get("tools")?.get())?;
        Some(tools.get("listChanged")?.get() == "true")
    })() == Some(true);
    if list_changed {
        metadata.insert(
            "result".into(),
            json!({"capabilities":{"tools":{"listChanged":true}}}),
        );
    }
    Some(Value::Object(metadata))
}

pub(crate) fn replay_initialize(line: &str, id: &Value) -> String {
    let Some(raw) = object(line) else {
        return format!(r#"{{"id":{id}}}"#);
    };
    let mut fields = Vec::with_capacity(raw.len() + 1);
    for (key, value) in &raw {
        fields.push(format!(
            "{}:{}",
            json!(key),
            if key == "id" {
                id.to_string()
            } else {
                value.get().to_owned()
            }
        ));
    }
    if !raw.contains_key("id") {
        fields.push(format!(r#""id":{id}"#));
    }
    format!("{{{}}}", fields.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_deep_payloads_but_validates_the_whole_line() {
        let payload = format!("{}0{}", "[".repeat(1000), "]".repeat(1000));
        let line = format!(r#"{{"id":0,"method":"tools/call","params":{payload}}}"#);
        assert_eq!(envelope(&line), Some(json!({"id":0,"method":"tools/call"})));
        assert!(envelope(&format!("{line} trailing")).is_none());
        assert!(envelope(r#"{"id":1,"method":"initialize","params":bad}"#).is_none());
        assert!(envelope("[]").is_none());
    }

    #[test]
    fn preserves_initialize_parameters_when_replacing_its_id() {
        let line = r#"{"id":1,"method":"initialize","params":{ "protocolVersion" : "v", "capabilities":{} }}"#;
        let replay = replay_initialize(line, &json!("replay"));
        assert_eq!(
            serde_json::from_str::<Value>(&replay).unwrap(),
            json!({"id":"replay","method":"initialize","params":{"protocolVersion":"v","capabilities":{}}})
        );
        assert!(replay.contains(r#"{ "protocolVersion" : "v", "capabilities":{} }"#));
    }

    #[test]
    fn only_true_list_changed_triggers_the_notification() {
        assert_eq!(
            envelope(r#"{"id":"r","result":{"capabilities":{"tools":{"listChanged":true}}}}"#)
                .unwrap()["result"]["capabilities"]["tools"]["listChanged"],
            true
        );
        for result in ["false", "1", "null", "\"true\""] {
            let line = format!(
                r#"{{"result":{{"capabilities":{{"tools":{{"listChanged":{result}}}}}}}}}"#
            );
            assert!(envelope(&line).unwrap().get("result").is_none());
        }
    }
}
