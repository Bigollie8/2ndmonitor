//! Marketplace server for Second-Monitor Hub.
//! `cargo run` starts it locally; see server/README.md for deployment.

use hub_marketplace::{build_state, router, state::Config};

#[tokio::main]
async fn main() {
    let cfg = Config::from_env();
    std::fs::create_dir_all(&cfg.data_dir).expect("create data dir");
    let conn = rusqlite::Connection::open(cfg.data_dir.join("marketplace.db")).expect("open db");
    let seed = hub_marketplace::keys::load_or_generate(&cfg.data_dir);
    println!("index signing pubkey: {}", hub_marketplace::keys::pubkey_hex(&seed));
    let state = build_state(cfg.clone(), conn, seed);
    hub_marketplace::housekeeping(state.clone());

    let addr = std::net::SocketAddr::from((cfg.bind_addr, cfg.port));
    println!("hub-marketplace listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    // Handlers learn who is calling from the connection itself; see limits.rs.
    let app = router(state).into_make_service_with_connect_info::<std::net::SocketAddr>();
    axum::serve(listener, app).await.expect("serve");
}
