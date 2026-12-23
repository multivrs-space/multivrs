<?php

declare(strict_types=1);

namespace Multivrs;

/** Sends email. */
final class Mail
{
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
     * @param string|list<string> $to
     * @param list<array{filename: string, content: string, contentType?: string}> $attachments
     * @return array{id: string, status: string}
     */
    public function send(
        string $from,
        string|array $to,
        string $subject,
        ?string $html = null,
        ?string $text = null,
        array $cc = [],
        array $bcc = [],
        array $replyTo = [],
        array $attachments = [],
        ?\DateTimeInterface $scheduledAt = null,
    ): array {
        $files = array_map(
            fn($one) => isset($one['content']) ? ['content' => base64_encode($one['content'])] + $one : $one,
            $attachments,
        );
        $sent = $this->link->call('POST', "$this->api/api/v1/mail/send", ['authorization' => "Bearer $this->key"], body: Link::given([
            'from' => $from,
            'to' => (array) $to,
            'subject' => $subject,
            'html' => $html,
            'text' => $text,
            'cc' => $cc ?: null,
            'bcc' => $bcc ?: null,
            'replyTo' => $replyTo ?: null,
            'attachments' => $files,
            'scheduledAt' => $scheduledAt?->format(DATE_RFC3339),
        ]));
        return $sent['data'] ?? $sent;
    }
}
