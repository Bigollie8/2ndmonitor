//! What waits to be sent to one phone.
//!
//! Two kinds of traffic share a connection. Results, `ready` and occasional
//! events (a new song, the weather) all matter and go through a queue in
//! order. Live streams (audio, system monitor) only matter while they are
//! fresh, so each keeps just its newest frame: on a weak link the phone skips
//! frames instead of falling seconds behind, and a reply never waits for old
//! audio.

use super::crypto;
use axum::extract::ws::Message;
use futures_util::{Sink, SinkExt};
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::Arc;
use tokio::sync::{mpsc, Notify};

/// In order, never replaced.
pub(crate) enum Out {
    Msg(Value),
    Close,
}

/// The newest frame of a live stream.
pub(crate) enum Frame {
    Json(Value),
    /// See `audio_kind`.
    Audio { kind: u8, body: Arc<[u8]> },
}

/// Events where an old frame is worthless.
pub(crate) fn is_stream(event: &str) -> bool {
    audio_kind(event).is_some() || event == "sysmon:tick"
}

/// Audio events can travel as binary messages, about five times smaller than
/// JSON. The plain text of one is `kind[1] || n[8, big endian] || body`,
/// sealed like every other frame but without base64. `n` counts together with
/// the JSON frames. The kinds and bodies are decoded in
/// app/src/phone/audioFrames.ts.
pub(crate) fn audio_kind(event: &str) -> Option<u8> {
    match event {
        "audio:spectrum" => Some(1),        // level, then the bands
        "audio:waveform" => Some(2),        // samples
        "audio:waveform_stereo" => Some(3), // left samples, then right
        _ => None,
    }
}

/// One slot per stream. A new frame takes the place of the unsent one and
/// keeps its turn, so a fast stream cannot starve a slow one.
#[derive(Default)]
pub(crate) struct Latest {
    slots: Mutex<VecDeque<(String, Frame)>>,
    wake: Notify,
}

impl Latest {
    pub(crate) fn put(&self, event: &str, frame: Frame) {
        {
            let mut slots = self.slots.lock();
            match slots.iter_mut().find(|(e, _)| e == event) {
                Some(slot) => slot.1 = frame,
                None => slots.push_back((event.to_string(), frame)),
            }
        }
        self.wake.notify_one();
    }

    async fn next(&self) -> Frame {
        loop {
            let first = self.slots.lock().pop_front();
            if let Some((_, frame)) = first {
                return frame;
            }
            self.wake.notified().await;
        }
    }
}

/// Seals and sends until the queue closes or the link fails. The queue always
/// goes first. `n` is given out here, at the moment of sending, so replacing a
/// waiting frame never leaves the phone a sequence that goes backwards.
pub(crate) async fn write_loop<S>(mut sink: S, mut rx: mpsc::Receiver<Out>, latest: Arc<Latest>, key: crypto::Key)
where
    S: Sink<Message> + Unpin,
{
    let mut n: u64 = 0;
    loop {
        let frame = tokio::select! {
            biased;
            out = rx.recv() => match out {
                Some(Out::Msg(v)) => Frame::Json(v),
                Some(Out::Close) => {
                    let _ = sink.send(Message::Close(None)).await;
                    return;
                }
                None => return,
            },
            frame = latest.next() => frame,
        };
        n += 1;
        let msg = match frame {
            Frame::Json(mut v) => {
                v["n"] = Value::from(n);
                Message::Text(crypto::seal(&key, v.to_string().as_bytes()).into())
            }
            Frame::Audio { kind, body } => {
                let mut plain = Vec::with_capacity(9 + body.len());
                plain.push(kind);
                plain.extend_from_slice(&n.to_be_bytes());
                plain.extend_from_slice(&body);
                Message::Binary(crypto::seal_bytes(&key, &plain).into())
            }
        };
        if sink.send(msg).await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    const KEY: crypto::Key = [7; 32];

    fn text(m: Message) -> Value {
        let Message::Text(t) = m else { panic!("expected text") };
        serde_json::from_slice(&crypto::open(&KEY, t.as_str()).unwrap()).unwrap()
    }

    /// A link that takes one frame and then stalls until the test reads.
    fn link() -> (impl Sink<Message, Error = ()> + Unpin, mpsc::Receiver<Message>) {
        let (tx, rx) = mpsc::channel::<Message>(1);
        let sink = Box::pin(futures_util::sink::unfold(tx, |tx, m| async move {
            tx.send(m).await.map_err(|_| ())?;
            Ok(tx)
        }));
        (sink, rx)
    }

    async fn read(rx: &mut mpsc::Receiver<Message>) -> Message {
        tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.expect("a frame").expect("open")
    }

    #[tokio::test]
    async fn a_stalled_link_gets_the_reply_and_only_the_newest_frame() {
        let (sink, mut wire) = link();
        let (tx, rx) = mpsc::channel(512);
        let latest = Arc::new(Latest::default());
        for i in 0..500 {
            latest.put("audio:spectrum", Frame::Json(json!({ "i": i })));
        }
        tx.send(Out::Msg(json!({ "t": "result" }))).await.unwrap();
        let w = tokio::spawn(write_loop(sink, rx, latest, KEY));

        let first = text(read(&mut wire).await);
        assert_eq!((first["t"].as_str(), first["n"].as_u64()), (Some("result"), Some(1)));
        let second = text(read(&mut wire).await);
        assert_eq!((second["i"].as_u64(), second["n"].as_u64()), (Some(499), Some(2)));
        drop(tx);
        w.await.unwrap();
        assert!(wire.recv().await.is_none(), "nothing else was waiting");
    }

    #[tokio::test]
    async fn a_busy_stream_does_not_starve_another() {
        let latest = Latest::default();
        latest.put("audio:spectrum", Frame::Json(json!(1)));
        latest.put("sysmon:tick", Frame::Json(json!("cpu")));
        latest.put("audio:spectrum", Frame::Json(json!(2)));
        assert!(matches!(latest.next().await, Frame::Json(v) if v == json!(2)));
        latest.put("audio:spectrum", Frame::Json(json!(3)));
        assert!(matches!(latest.next().await, Frame::Json(v) if v == json!("cpu")));
    }

    #[tokio::test]
    async fn audio_travels_as_bytes_and_shares_the_sequence() {
        let (sink, mut wire) = link();
        let (tx, rx) = mpsc::channel(8);
        let latest = Arc::new(Latest::default());
        tx.send(Out::Msg(json!({ "t": "ready" }))).await.unwrap();
        latest.put("audio:waveform", Frame::Audio { kind: 2, body: vec![128, 0, 255].into() });
        tokio::spawn(write_loop(sink, rx, latest, KEY));
        assert_eq!(text(read(&mut wire).await)["n"], 1);
        let Message::Binary(raw) = read(&mut wire).await else { panic!("expected binary") };
        assert_eq!(crypto::open_bytes(&KEY, &raw).unwrap(), [2, 0, 0, 0, 0, 0, 0, 0, 2, 128, 0, 255]);
        drop(tx);
    }
}
