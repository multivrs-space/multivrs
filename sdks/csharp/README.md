# Multivrs for .NET

Auth, Database, Storage, Realtime and Mail, for .NET 8 and newer.

```bash
dotnet add package Multivrs
```

```csharp
var multivrs = new MultivrsClient(); // reads the MULTIVRS_… variables

var paid = await multivrs.Data.Table("orders").Where("status", "eq", "paid").RowsAsync<Order>();
var person = await multivrs.Auth.VerifyAsync(token);
```

In ASP.NET Core, add `Multivrs.AspNetCore` and call `builder.Services.AddMultivrs()`;
then `[Authorize]` works as it always does.
Read the [documentation](https://multivrs.space/docs/dotnet).
