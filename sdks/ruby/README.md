# Multivrs for Ruby

Auth, Database, Storage, Realtime and Mail, for Ruby 3.1 and newer.

```bash
bundle add multivrs
```

```ruby
require "multivrs"

multivrs = Multivrs.new # reads the MULTIVRS_… variables

orders = multivrs.data.table("orders").where("status", "eq", "paid").limit(20).rows
message = multivrs.data.run("messages.send", room: "general", body: "Hello")
person = multivrs.auth.verify(token)
```

`Multivrs::Middleware` and `Multivrs::Controller` protect your Rails routes.
Read the [documentation](https://multivrs.space/docs/ruby).
