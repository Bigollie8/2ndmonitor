//! Marketplace server for Second-Monitor Hub.
//! `cargo run` starts it locally; see server/README.md for deployment.

use hub_marketplace::{build_state, housekeeping, router, state::Config};

#[tokio::main]
async fn main() {
    let cfg = Config::from_env();
    hub_marketplace::observe::log_sqlite_errors();
    std::fs::create_dir_all(&cfg.data_dir).expect("create data dir");
    let conn = rusqlite::Connection::open(cfg.data_dir.join("marketplace.db")).expect("open db");
    let seed = hub_marketplace::keys::load_or_generate(&cfg.data_dir);
    println!("index signing pubkey: {}", hub_marketplace::keys::pubkey_hex(&seed));
    let state = build_state(cfg.clone(), conn, seed);
    housekeeping(state.clone());

    let addr = std::net::SocketAddr::from((cfg.bind_addr, cfg.port));
    println!("hub-marketplace listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    // Handlers learn who is calling from the connection itself; see limits.rs.
    let app = router(state.clone()).into_make_service_with_connect_info::<std::net::SocketAddr>();
    axum::serve(listener, app).with_graceful_shutdown(asked_to_stop()).await.expect("serve");

    // Fold the write-ahead log into the database, so that copying the one file
    // while the server is stopped copies everything.
    let folded = state.db.lock().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    if let Err(e) = folded {
        eprintln!("[db] checkpoint on shutdown: {e}");
    }
    println!("stopped");
}

/// Resolves on Ctrl-C, or on the SIGTERM that systemd and Docker send. New
/// connections stop there and requests already in progress are finished.
async fn asked_to_stop() {
    let ctrl_c = async { tokio::signal::ctrl_c().await.expect("listen for ctrl-c") };
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("listen for SIGTERM");
        tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    ctrl_c.await;
    println!("stopping: finishing requests in progress");
}
