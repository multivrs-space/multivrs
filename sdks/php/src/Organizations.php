<?php

declare(strict_types=1);

namespace Multivrs;

/** The organizations in your app. An `$organization` is its id or its slug. */
final readonly class Organizations
{
    public function __construct(private Auth $auth)
    {
    }

    private function call(string $method, array $path = [], array $query = [], ?array $body = null): mixed
    {
        return $this->auth->call($method, ['organizations', ...$path], $query, $body);
    }

    /** @return array{data: list<array>, total: int} */
    public function list(?int $limit = null, ?int $offset = null): array
    {
        return $this->call('GET', query: ['limit' => $limit, 'offset' => $offset]);
    }

    public function get(string $organization): array
    {
        return $this->call('GET', [$organization]);
    }

    /** `created_by` in `$more` is the id of the user to make its first admin. */
    public function create(string $name, array $more = []): array
    {
        return $this->call('POST', body: ['name' => $name] + $more);
    }

    public function update(string $organization, array $changes): array
    {
        return $this->call('PATCH', [$organization], body: $changes);
    }

    public function delete(string $organization): void
    {
        $this->call('DELETE', [$organization]);
    }

    /** @return array{data: list<array>, total: int} */
    public function members(string $organization, ?int $limit = null, ?int $offset = null): array
    {
        return $this->call('GET', [$organization, 'members'], ['limit' => $limit, 'offset' => $offset]);
    }

    /** Straight in, with no email. The role is `member` unless you say. */
    public function addMember(string $organization, string $userId, ?string $role = null): void
    {
        $this->call('POST', [$organization, 'members'], body: Link::given(['user_id' => $userId, 'role' => $role]));
    }

    public function setRole(string $organization, string $userId, string $role): void
    {
        $this->call('PATCH', [$organization, 'members', $userId], body: ['role' => $role]);
    }

    public function removeMember(string $organization, string $userId): void
    {
        $this->call('DELETE', [$organization, 'members', $userId]);
    }

    public function invitations(string $organization): array
    {
        return $this->call('GET', [$organization, 'invitations'])['data'];
    }

    /**
     * Email people a link to join. `skipped` says who it left out, and why.
     *
     * @param list<string> $emails
     */
    public function invite(string $organization, array $emails, ?string $role = null): array
    {
        return $this->call('POST', [$organization, 'invitations'], body: Link::given(['emails' => $emails, 'role' => $role]));
    }

    public function revokeInvitation(string $organization, string $id): void
    {
        $this->call('DELETE', [$organization, 'invitations', $id]);
    }

    public function domains(string $organization): array
    {
        return $this->call('GET', [$organization, 'domains'])['data'];
    }

    /** Its `record` is what they add to their DNS before `verifyDomain`. */
    public function addDomain(string $organization, string $domain, ?string $mode = null, ?string $role = null): array
    {
        return $this->call('POST', [$organization, 'domains'], body: Link::given(['domain' => $domain, 'mode' => $mode, 'role' => $role]));
    }

    public function updateDomain(string $organization, string $id, array $changes): array
    {
        return $this->call('PATCH', [$organization, 'domains', $id], body: $changes);
    }

    /** Look for its DNS record. Throws until it's there. */
    public function verifyDomain(string $organization, string $id): array
    {
        return $this->call('POST', [$organization, 'domains', $id, 'verify']);
    }

    public function removeDomain(string $organization, string $id): void
    {
        $this->call('DELETE', [$organization, 'domains', $id]);
    }

    public function teams(string $organization): array
    {
        return $this->call('GET', [$organization, 'teams'])['data'];
    }

    /** `slug` is what tokens call it, and never changes. */
    public function createTeam(string $organization, string $name, ?string $slug = null): array
    {
        return $this->call('POST', [$organization, 'teams'], body: Link::given(['name' => $name, 'slug' => $slug]));
    }

    public function renameTeam(string $organization, string $id, string $name): array
    {
        return $this->call('PATCH', [$organization, 'teams', $id], body: ['name' => $name]);
    }

    public function deleteTeam(string $organization, string $id): void
    {
        $this->call('DELETE', [$organization, 'teams', $id]);
    }

    public function addToTeam(string $organization, string $id, string $userId): void
    {
        $this->call('PUT', [$organization, 'teams', $id, 'members', $userId]);
    }

    public function removeFromTeam(string $organization, string $id, string $userId): void
    {
        $this->call('DELETE', [$organization, 'teams', $id, 'members', $userId]);
    }
}
