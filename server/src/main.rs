//! Marketplace server for Second-Monitor Hub.
//!   hub-marketplace                  serve (what runs in production)
//!   hub-marketplace init             create the signing key and database, once
//!   hub-marketplace backup <folder>  checked copy of the database, while serving
//!   hub-marketplace pubkey           the public key the app has to pin
//! See server/README.md for running it locally and for deployment.

use hub_marketplace::{build_state, housekeeping, keys, ops, router, state::Config};

#[tokio::main]
async fn main() {
    let cfg = Config::from_env();
    hub_marketplace::observe::log_sqlite_errors();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] | ["serve"] => {}
        ["init"] => {
            let seed = ops::init(&cfg).unwrap_or_else(|e| stop(&e));
            println!("ready: {}", cfg.data_dir.display());
            println!("index signing pubkey: {}", keys::pubkey_hex(&seed));
            return;
        }
        ["pubkey"] => {
            let seed = keys::load(&cfg.data_dir, None).unwrap_or_else(|e| stop(&e));
            println!("{}", keys::pubkey_hex(&seed));
            return;
        }
        ["backup", folder] => {
            let (file, bundles) = ops::backup(&cfg, folder.as_ref()).unwrap_or_else(|e| stop(&e));
            println!("{} ({bundles} published bundles)", file.display());
            return;
        }
        _ => stop("usage: hub-marketplace [serve | init | pubkey | backup <folder>]"),
    }

    let (conn, seed) = ops::open(&cfg).unwrap_or_else(|e| stop(&e));
    println!("index signing pubkey: {}", keys::pubkey_hex(&seed));
    let state = build_state(cfg.clone(), conn, seed);
    housekeeping(state.clone());

    let addr = std::net::SocketAddr::from((cfg.bind_addr, cfg.port));
    println!("hub-marketplace listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    // Handlers learn who is calling from the connection itself; see limits.rs.
    let app = router(state.clone()).into_make_service_with_connect_info::<std::net::SocketAddr>();
    axum::serve(listener, app).with_graceful_shutdown(asked_to_stop()).await.expect("serve");

    state.index.save_downloads(&state.db.lock());

    // Fold the write-ahead log into the database, so that copying the one file
    // while the server is stopped copies everything.
    let folded = state.db.lock().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    if let Err(e) = folded {
        eprintln!("[db] checkpoint on shutdown: {e}");
    }
    println!("stopped");
}

fn stop(why: &str) -> ! {
    eprintln!("hub-marketplace: {why}");
    std::process::exit(1)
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
