<?php

/** Run with: bun sdks/conformance/server.ts php sdks/php/tests/run.php */

declare(strict_types=1);

use Multivrs\{Multivrs, MultivrsException, Webhooks};

spl_autoload_register(fn($class) => require __DIR__ . '/../src/' . strtr(substr($class, 9), '\\', '/') . '.php');
set_error_handler(fn($level, $message, $file, $line) => (error_reporting() & $level) && throw new ErrorException($message, 0, $level, $file, $line));

$checks = 0;
function same(mixed $wanted, mixed $given): void
{
    $GLOBALS['checks']++;
    if ($wanted !== $given) {
        throw new Exception(json_encode($given) . ' is not ' . json_encode($wanted));
    }
}
function refused(string $code, callable $do): MultivrsException
{
    try {
        $do();
    } catch (MultivrsException $error) {
        if ($code !== '') {
            same($code, $error->errorCode);
        }
        return $error;
    }
    throw new Exception("It should have been refused: $code");
}
$env = fn(string $name) => getenv("TEST_$name") ?: throw new Exception('Run this with sdks/conformance/server.ts');
const BACK = 'https://app.test/callback';
$multivrs = new Multivrs();

// Tokens
$claims = $multivrs->auth->verify($env('TOKEN'));
same(['user_ada', 'sess_1'], [$claims->userId, $claims->sessionId]);
same(true, $claims->allows(role: 'admin', permission: 'invoices:write', team: 'design'));
same(false, $claims->allows(permission: 'invoices:delete'));
foreach (['FORGED', 'OTHER_APP', 'OTHER_ISSUER', 'UNSIGNED'] as $name) {
    refused('invalid_token', fn() => $multivrs->auth->verify($env("TOKEN_$name")));
}
foreach (['', 'a.b', 'a.b.c', 'W10.W10.W10', '....'] as $text) {
    refused('invalid_token', fn() => $multivrs->auth->verify($text));
}
refused('token_expired', fn() => $multivrs->auth->verify($env('TOKEN_EXPIRED')));
same(null, $multivrs->auth->fromHeader(null));
same(null, $multivrs->auth->fromHeader('Bearer nope'));
same('user_ada', $multivrs->auth->fromHeader('Bearer ' . $env('TOKEN'))->userId);
same(false, str_contains(print_r([$multivrs, $multivrs->auth, $multivrs->data, $multivrs->storage], true), 'conformance'));

// Signing in
$asked = $multivrs->auth->signIn(BACK, provider: 'google');
parse_str(parse_url($asked->url, PHP_URL_QUERY), $query);
$challenge = rtrim(strtr(base64_encode(hash('sha256', $asked->codeVerifier, true)), '+/', '-_'), '=');
same([$asked->state, 'google', $challenge], [$query['state'], $query['provider'], $query['code_challenge']]);
$tokens = $multivrs->auth->exchangeCode($challenge, $asked->codeVerifier, BACK);
same('user_ada', $multivrs->auth->verify($tokens->accessToken)->userId);
same('refresh_2', $multivrs->auth->refresh('refresh_1')->refreshToken);
refused('', fn() => $multivrs->auth->refresh('refresh_0'));
$multivrs->auth->signOut('refresh_2');
same('ada@example.com', $multivrs->auth->profile('x')['email']);

// Users
$users = $multivrs->auth->users;
same('user_ada', $users->list(email: 'ada@example.com')['data'][0]['id']);
same('pro', $users->get('user_ada')['public_metadata']['plan']);
same('Ada L', $users->update('user_ada', ['name' => 'Ada L'])['name']);
same('act', $users->actAs('user_ada', 'support@acme.com', sessionMinutes: 30)['token']);
same('in', $users->createSignInToken('user_ada')['token']);
same('sess_1', $users->sessions('user_ada')[0]['id']);
same('acme', $users->organizations('user_ada')[0]['slug']);
same([0, 100], array_column($users->import(array_fill(0, 150, ['email' => 'a@example.com']))['created'], 'index'));
$users->delete('user_ada');
same(404, refused('not_found', fn() => $users->get('user_missing'))->status);
same('user_ada', $multivrs->auth->sessions->get('sess_1')['user_id']);
$multivrs->auth->sessions->revoke('sess_1');

// Organizations
$orgs = $multivrs->auth->organizations;
same('acme', $orgs->create('Acme', ['created_by' => 'user_ada'])['slug']);
same(1, $orgs->list()['total']);
same('org_1', $orgs->get('acme')['id']);
same('Acme 2', $orgs->update('acme', ['name' => 'Acme 2'])['name']);
$orgs->addMember('acme', 'user_ada', 'admin');
$orgs->setRole('acme', 'user_ada', 'member');
same('user_ada', $orgs->members('acme')['data'][0]['user_id']);
$orgs->removeMember('acme', 'user_ada');
same(['bo@acme.com'], $orgs->invite('acme', ['bo@acme.com'])['invited']);
same('inv_1', $orgs->invitations('acme')[0]['id']);
$orgs->revokeInvitation('acme', 'inv_1');
same('dom_1', $orgs->addDomain('acme', 'acme.com')['id']);
same('acme.com', $orgs->verifyDomain('acme', 'dom_1')['domain']);
same('suggest', $orgs->updateDomain('acme', 'dom_1', ['mode' => 'suggest'])['mode']);
same(1, count($orgs->domains('acme')));
$orgs->removeDomain('acme', 'dom_1');
same('team_1', $orgs->createTeam('acme', 'Design')['id']);
same('Art', $orgs->renameTeam('acme', 'team_1', 'Art')['name']);
$orgs->addToTeam('acme', 'team_1', 'user_ada');
$orgs->removeFromTeam('acme', 'team_1', 'user_ada');
same('design', $orgs->teams('acme')[0]['slug']);
$orgs->deleteTeam('acme', 'team_1');
$orgs->delete('acme');

// Tables
$orders = $multivrs->data->table('orders');
same(1, $orders->create(['note' => 'a.b,c', 'paid' => true])['id']);
same(2, $orders->insert([['note' => 'two', 'paid' => false], ['note' => 'three', 'paid' => null]]));
same(1, $orders->where('note', 'eq', 'a.b,c')->rows()[0]['id']);
same(1, $orders->where('paid', 'eq', true)->count());
same('three', $orders->whereNull('paid')->first()['note']);
same([['id' => 3], ['id' => 1]], $orders->whereIn('id', [1, 3])->order('id', 'desc')->rows('id'));
same('two', $orders->order('id')->offset(1)->first()['note']);
same([1, 2, 3], array_column(iterator_to_array($orders->order('id')), 'id'));
same(1, $orders->upsert(['id' => 2, 'note' => '2'], ['id']));
same(1, $orders->where('id', 'eq', 2)->update(['note' => 'changed']));
refused('bad_request', fn() => $orders->delete());
same(3, $orders->where('id', 'gt', 0)->delete());
same(null, $orders->first());

// More of tables
$reports = $multivrs->data->table('reports');
$lines = $multivrs->data->table('line items')->where('price', 'gt', 5)->order('price', 'desc')->limit(2);
$found = $reports->whereAny(['status', 'eq', 'open'], ['id', 'in', [1, 2]], ['paid', 'is', null])
    ->search('red shoe', 'title', 'text')->with('customers')->with($lines, as: 'lines', by: 'report_id')->first();
same(['Ada', 'Shoe'], [$found['customers']['name'], $found['lines'][0]['title']]);
same(2, $reports->near('looks', [1, 0.5])->first()['id']);
same(9.5, $reports->totals(by: ['status'], count: true, sum: ['total'])[0]['sum']['total']);

// Documents
$notes = $multivrs->data->documents('notes');
$ids = fn(iterable $found) => array_column([...$found], '_id');
same(1, $notes->create(['_id' => 'a/1', 'text' => 'Hello', 'tags' => ['x'], 'views' => 1])['_version']);
$changed = $notes->update('a/1', set: ['text' => 'Hi'], increment: ['views' => 2], push: ['tags' => 'y']);
same(['Hi', 3, ['x', 'y']], [$changed['text'], $changed['views'], $changed['tags']]);
refused('conflict', fn() => $notes->set('a/1', ['text' => 'Mine'], version: 1));
$notes->set('b', ['text' => 'Second']);
$notes->set('c', ['text' => 'Third']);
same(['a/1'], $ids($notes->where('tags', 'contains', 'y')->list()));
same(['b', 'c'], $ids($notes->where('_id', 'in', ['b', 'c'])->list()));
same(true, $notes->limit(2)->page()->next !== null);
same(['a/1', 'b', 'c'], $ids($notes->limit(1)));
same('b', $notes->search('Second')->near('vector', [1, 0.5])->first()['_id']);
$multivrs->data->batch([
    ['do' => 'create', 'collection' => 'logs', 'data' => ['text' => 'x']],
    ['do' => 'delete', 'collection' => 'notes', 'id' => 'c'],
]);
$notes->delete('b');
refused('not_found', fn() => $notes->get('b'));

// Functions
same(['args' => ['room' => '1'], 'function' => 'messages.send', 'signedIn' => false], $multivrs->data->run('messages.send', ['room' => '1']));
same(true, $multivrs->data->asUser('token')->run('messages.list')['signedIn']);
$failed = refused('app', fn() => $multivrs->data->run('messages.fail'));
same(['You already voted', ['votes' => 1]], [$failed->getMessage(), $failed->data]);

// Storage
$storage = $multivrs->storage;
same(5, $storage->put('notes/a b.txt', 'hello')['size']);
same('notes/a b.txt', $storage->list('notes/')['files'][0]['pathname']);
same(true, str_ends_with($storage->url('notes/a b.txt', 60), 'a b.txt'));
$begun = $storage->handleUpload(['pathname' => '../me', 'size' => 5], fn() => ['pathname' => 'avatars/ada.png']);
same(true, str_ends_with($begun['uploadUrl'], '/avatars/ada.png'));
same(404, refused('', fn() => $storage->handleUpload(['ticket' => $begun['ticket']], fn() => []))->status);
same(403, refused('', fn() => $storage->handleUpload(['ticket' => $begun['ticket'] . 'x'], fn() => []))->status);
same(1, $storage->delete('notes/a b.txt', 'nothing'));

// Realtime and mail
$pass = $multivrs->realtime->createPass(user: 'ada', listen: ['room:1']);
same(['user' => 'ada', 'listen' => ['room:1'], 'send' => []], json_decode($pass['token'], true));
same(1, $multivrs->realtime->send('room:1', 'hello', ['n' => 1]));
same('mail_1', $multivrs->mail->send(from: 'a@example.com', to: 'bo@example.com', subject: 'Hi', text: 'Hi')['id']);

// Webhooks
$headers = ['Webhook-Id' => $env('WEBHOOK_ID'), 'Webhook-Timestamp' => $env('WEBHOOK_TIMESTAMP'), 'Webhook-Signature' => $env('WEBHOOK_SIGNATURE')];
[$body, $secret] = [$env('WEBHOOK_BODY'), $env('WEBHOOK_SECRET')];
$event = Webhooks::verify($headers, $body, $secret);
same(['user.created', 'evt_1'], [$event['type'], $event['id']]);
$old = ['Webhook-Timestamp' => $env('WEBHOOK_OLD_TIMESTAMP'), 'Webhook-Signature' => $env('WEBHOOK_OLD_SIGNATURE')] + $headers;
foreach ([[$headers, "$body "], [$old, $body], [[], $body]] as [$given, $text]) {
    refused('invalid_webhook', fn() => Webhooks::verify($given, $text, $secret));
}

echo "$checks checks pass\n";
