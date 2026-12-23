<?php

declare(strict_types=1);

namespace Multivrs;

/** What a token says. */
final readonly class Claims
{
    public string $userId;
    public string $sessionId;
    /** Where they're working now: id, slug, role, permissions and teams. */
    public ?array $organization;
    /** Which of your own people it really is, while they're signed in as this user. */
    public ?string $actor;

    /** @param array<string, mixed> $all Everything, your own claims included. */
    public function __construct(public array $all)
    {
        $this->userId = $all['sub'];
        $this->sessionId = $all['sid'];
        $this->organization = $all['org'] ?? null;
        $this->actor = $all['act']['sub'] ?? null;
    }

    /** Whether they may, by the organization they're working in. Without one, never. */
    public function allows(?string $role = null, ?string $permission = null, ?string $team = null): bool
    {
        $org = $this->organization;
        return $org !== null
            && ($role === null || $org['role'] === $role)
            && ($permission === null || in_array($permission, $org['permissions'] ?? [], true))
            && ($team === null || in_array($team, $org['teams'] ?? [], true));
    }
}
