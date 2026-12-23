# Multivrs for PHP

Auth, Database, Storage, Realtime and Mail, for PHP 8.2 and newer.

```bash
composer require multivrs/multivrs
```

```php
$multivrs = new Multivrs\Multivrs(); // reads the MULTIVRS_… variables

$orders = $multivrs->data->table('orders')->where('status', 'eq', 'paid')->limit(20)->rows();
$message = $multivrs->data->run('messages.send', ['room' => 'general', 'body' => 'Hello']);
$person = $multivrs->auth->verify($token);
```

In Laravel there's nothing to set up: take `Multivrs` in a controller, and protect
routes with the `multivrs` middleware.
Read the [documentation](https://multivrs.space/docs/php).
