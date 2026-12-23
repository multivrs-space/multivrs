# Multivrs for Python

Auth, Database, Storage, Realtime and Mail, for Python 3.10 and newer.

```bash
pip install multivrs
```

```python
from multivrs import Multivrs

multivrs = Multivrs()  # reads the MULTIVRS_… variables

orders = multivrs.data.table("orders").where("status", "eq", "paid").limit(20).rows()
message = multivrs.data.run("messages.send", room="general", body="Hello")
person = multivrs.auth.verify(token)
```

`multivrs.fastapi`, `multivrs.flask` and `multivrs.django` protect your routes.
Read the [documentation](https://multivrs.space/docs/python).
