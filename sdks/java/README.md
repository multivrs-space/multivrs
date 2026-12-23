# Multivrs for Java

Auth, Database, Storage, Realtime and Mail, for Java 17 and newer.

```xml
<dependency>
  <groupId>space.multivrs</groupId>
  <artifactId>multivrs</artifactId>
  <version>0.1.0</version>
</dependency>
```

```java
var multivrs = new Multivrs(); // reads the MULTIVRS_… variables

List<Order> paid = multivrs.data().table("orders").where("status", "eq", "paid").rows(Order.class);
Claims person = multivrs.auth().verify(token);
```

In Spring Boot, register `SignedInFilter` to protect routes.
Read the [documentation](https://multivrs.space/docs/java).
