//! The one thread that reads and saves goals. It may wait for the disk, or for another Goaal that
//! is saving, so the server sends it work and goes on with other requests meanwhile.
//!
//! Work is done in the order it was sent, so two saves from this server never meet.
use std::path::PathBuf;
use std::sync::{Mutex, mpsc};
use std::thread::{self, JoinHandle};

use goaal_store::{Chats, Error, Repository, Result};
use tokio::sync::oneshot;

type Work = Box<dyn FnOnce(&Chats) + Send>;

pub struct Storage {
    directory: PathBuf,
    /// Started with the first request.
    thread: Mutex<Option<(mpsc::Sender<Work>, JoinHandle<()>)>>,
}

impl Storage {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory, thread: Mutex::new(None) }
    }

    /// Runs `action` on the storage thread. It goes on when the one who asked stops waiting, such as
    /// a browser that was closed: a save is never left half-way.
    pub async fn run<T: Send + 'static>(&self, action: impl FnOnce(&Repository) -> Result<T> + Send + 'static) -> Result<T> {
        self.run_chats(|chats| action(chats.workspace())).await
    }

    /// The same, for the chats and the work on tasks.
    pub async fn run_chats<T: Send + 'static>(&self, action: impl FnOnce(&Chats) -> Result<T> + Send + 'static) -> Result<T> {
        let (sender, answer) = oneshot::channel();
        self.send(Box::new(move |chats| drop(sender.send(action(chats)))))?;
        answer.await.unwrap_or_else(|_| Err(Error::new("The storage thread stopped.")))
    }

    fn send(&self, work: Work) -> Result<()> {
        let mut thread = self.thread.lock().expect("no thread panics with the lock");
        if thread.is_none() {
            let directory = self.directory.clone();
            let (sender, receiver) = mpsc::channel::<Work>();
            let started = thread::Builder::new().name("storage".into()).stack_size(8 * 1024 * 1024).spawn(move || {
                let chats = match Chats::new(&directory) {
                    Ok(chats) => chats,
                    Err(error) => return eprintln!("Goaal could not open its data folder: {error}"),
                };
                for work in receiver {
                    work(&chats);
                }
            })?;
            *thread = Some((sender, started));
        }
        let (sender, _) = thread.as_ref().expect("it was just started");
        sender.send(work).map_err(|_| Error::new("The storage thread stopped."))
    }

    /// Finishes the work that was sent, then closes the database.
    pub fn close(&self) {
        let thread = self.thread.lock().expect("no thread panics with the lock").take();
        if let Some((sender, thread)) = thread {
            drop(sender);
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn finishes_what_was_sent_before_it_closes() {
        let folder = tempfile::tempdir().unwrap();
        let storage = Storage::new(folder.path().to_owned());
        let file = folder.path().join("done");
        let path = file.clone();
        // Nobody waits for this one.
        let abandoned = storage.run(move |_| {
            thread::sleep(Duration::from_millis(200));
            Ok(std::fs::write(path, "")?)
        });
        assert!(tokio::time::timeout(Duration::from_millis(10), abandoned).await.is_err());
        storage.close();
        assert!(file.exists());
    }
}
