<?php

declare(strict_types=1);

namespace Multivrs;

/** Sends to people's browsers as it happens. */
final class Realtime
{
    private ?array $own = null;

    public function __construct(
        private Link $link,
        private string $api,
        #[\SensitiveParameter] private string $key,
    ) {
    }

    public function __debugInfo(): array
    {
        return [];
    }

    /**
     * A pass to some channels for one person. Check who they are first, then give it to the
     * browser as it is. `room:*` is every channel starting `room:`.
     *
     * @param list<string> $listen
     * @param list<string> $send
     */
    public function createPass(?string $user = null, array $listen = [], array $send = [], ?int $expiresIn = null): array
    {
        return $this->link->call(
            'POST',
            "$this->api/api/v1/realtime/token",
            ['authorization' => "Bearer $this->key"],
            body: Link::given(['user' => $user, 'listen' => $listen, 'send' => $send, 'expiresIn' => $expiresIn]),
        );
    }

    /** Send to a channel. Returns how many connections got it. */
    public function send(string $channel, string $event, mixed $data = null): int
    {
        return $this->sendMany([['channel' => $channel, 'event' => $event, 'data' => $data]]);
    }

    /** Up to 100 at once, each a `channel`, `event` and `data`. */
    public function sendMany(array $messages): int
    {
        if ($this->own === null || strtotime($this->own['expiresAt']) - time() < 60) {
            $this->own = $this->createPass(send: ['*']);
        }
        return $this->link->call(
            'POST',
            preg_replace('/^ws/', 'http', $this->own['url']) . '/publish',
            ['authorization' => "Bearer {$this->own['token']}"],
            body: ['messages' => $messages],
        )['delivered'];
    }
}
