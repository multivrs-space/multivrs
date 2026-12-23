# Multivrs for Rust

Auth, Database, Storage, Realtime and Mail.

```bash
cargo add multivrs
```

```rust
let multivrs = multivrs::Multivrs::new(); // reads the MULTIVRS_… variables

let orders: Vec<Order> = multivrs.data()?.table("orders").filter("status", "eq", "paid").rows().await?;
let person = multivrs.auth()?.verify(token).await?;
```

With the `axum` feature, take `multivrs::axum::SignedIn` in a handler to protect it.
Read the [documentation](https://multivrs.space/docs/rust).
