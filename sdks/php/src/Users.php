<?php

declare(strict_types=1);

namespace Multivrs;

/** Your app's users. Needs the secret key. */
final readonly class Users
{
    public function __construct(private Auth $auth)
    {
    }

    /** @return array{data: list<array>, total: int} */
    public function list(?int $limit = null, ?int $offset = null, ?string $email = null, ?string $externalId = null): array
    {
        return $this->auth->call('GET', ['users'], ['limit' => $limit, 'offset' => $offset, 'email' => $email, 'external_id' => $externalId]);
    }

    public function get(string $id): array
    {
        return $this->auth->call('GET', ['users', $id]);
    }

    /**
     * @param array<string, mixed> $changes Some of name, username, image_url, external_id,
     *     public_metadata, private_metadata and unsafe_metadata.
     */
    public function update(string $id, array $changes): array
    {
        return $this->auth->call('PATCH', ['users', $id], body: $changes);
    }

    public function delete(string $id): void
    {
        $this->auth->call('DELETE', ['users', $id]);
    }

    /** The organizations they're in, with their role in each. */
    public function organizations(string $id): array
    {
        return $this->auth->call('GET', ['users', $id, 'organizations'])['data'];
    }

    public function sessions(string $id): array
    {
        return $this->auth->call('GET', ['users', $id, 'sessions'])['data'];
    }

    /** A link that signs them in, once. Anyone who opens it is in. */
    public function createSignInToken(string $id, ?int $expiresInMinutes = null, ?string $returnTo = null): array
    {
        $body = Link::given(['expires_in_minutes' => $expiresInMinutes, 'return_to' => $returnTo]);
        return $this->auth->call('POST', ['users', $id, 'sign-in-tokens'], body: $body);
    }

    /** A link that signs one of your own people in as this user. `actor` is who. */
    public function actAs(string $id, string $actor, ?int $sessionMinutes = null, ?string $returnTo = null): array
    {
        $body = Link::given(['actor' => $actor, 'session_minutes' => $sessionMinutes, 'return_to' => $returnTo]);
        return $this->auth->call('POST', ['users', $id, 'act-as'], body: $body);
    }

    /**
     * Bring people over from another service, with their passwords. Any number.
     *
     * @param list<array> $people
     * @return array{created: list<array>, skipped: list<array>}
     */
    public function import(array $people): array
    {
        $all = ['created' => [], 'skipped' => []];
        foreach (array_chunk($people, 100) as $slice => $some) {
            $done = $this->auth->call('POST', ['users', 'import'], body: ['users' => $some]);
            foreach ($all as $part => $_) {
                foreach ($done[$part] as $one) {
                    $all[$part][] = ['index' => $one['index'] + $slice * 100] + $one;
                }
            }
        }
        return $all;
    }
}
