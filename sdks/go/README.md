# Multivrs for Go

Auth, Database, Storage, Realtime and Mail, with nothing but the standard library.

```bash
go get github.com/multivrs-space/multivrs/sdks/go
```

```go
import multivrs "github.com/multivrs-space/multivrs/sdks/go"

client := multivrs.New(multivrs.Config{}) // reads the MULTIVRS_… variables

orders, err := multivrs.Rows[Order](ctx, client.Data.Table("orders").Where("status", "eq", "paid"))
person, err := client.Auth.Verify(ctx, token)
```

Read the [documentation](https://multivrs.space/docs/go).
