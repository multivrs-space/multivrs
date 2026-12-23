<?php

declare(strict_types=1);

namespace Multivrs;

/**
 * Every Multivrs product. Each reads its own settings, when it's first used.
 *
 *     $multivrs = new Multivrs(); // reads the MULTIVRS_… variables
 *     $orders = $multivrs->data->table('orders')->where('status', 'eq', 'paid')->rows();
 *
 * @property-read Auth $auth
 * @property-read Data $data
 * @property-read Storage $storage
 * @property-read Realtime $realtime
 * @property-read Mail $mail
 */
final class Multivrs
{
    private const SETTINGS = [
        'authIssuer' => 'MULTIVRS_AUTH_ISSUER',
        'authClientId' => 'MULTIVRS_AUTH_CLIENT_ID',
        'authSecretKey' => 'MULTIVRS_AUTH_SECRET_KEY',
        'databaseUrl' => 'MULTIVRS_DATABASE_API_URL',
        'databaseKey' => 'MULTIVRS_DATABASE_SECRET_KEY',
        'projectKey' => 'MULTIVRS_PROJECT_KEY',
        'apiKey' => 'MULTIVRS_API_KEY',
        'apiUrl' => 'MULTIVRS_API_URL',
    ];

    private Link $link;
    /** @var array<string, object> */
    private array $made = [];

    /**
     * @param array<string, ?string> $settings Any of authIssuer, authClientId, authSecretKey,
     *     databaseUrl, databaseKey, projectKey, apiKey and apiUrl. The rest come from the environment.
     * @param ?Cache $cache Where Auth's public keys are kept between requests. Files without it.
     */
    public function __construct(
        #[\SensitiveParameter] private array $settings = [],
        private ?Cache $cache = null,
    ) {
        if ($unknown = array_diff_key($settings, self::SETTINGS)) {
            throw new \InvalidArgumentException('Multivrs has no setting ' . implode(', ', array_keys($unknown)));
        }
        $this->link = new Link();
    }

    public function __get(string $name): object
    {
        return $this->made[$name] ??= match ($name) {
            'auth' => new Auth(
                $this->link,
                $this->cache ?? new FileCache(),
                $this->need('authIssuer'),
                $this->need('authClientId'),
                $this->get('authSecretKey'),
            ),
            'data' => new Data($this->link, $this->need('databaseUrl'), $this->need('databaseKey')),
            'storage' => new Storage($this->link, $this->api(), $this->need('projectKey')),
            'realtime' => new Realtime($this->link, $this->api(), $this->need('projectKey')),
            'mail' => new Mail($this->link, $this->api(), $this->need('apiKey')),
            default => throw new \Error("Multivrs has no $name"),
        };
    }

    /** Never shows a key, in an error page or a log. */
    public function __debugInfo(): array
    {
        return [];
    }

    private function get(string $name): ?string
    {
        $value = $this->settings[$name] ?? $_ENV[self::SETTINGS[$name]] ?? getenv(self::SETTINGS[$name]);
        return is_string($value) && $value !== '' ? $value : null;
    }

    private function need(string $name): string
    {
        return $this->get($name)
            ?? throw new MultivrsException('Set ' . self::SETTINGS[$name] . ", or pass $name to Multivrs", errorCode: 'config');
    }

    private function api(): string
    {
        return rtrim($this->get('apiUrl') ?? 'https://multivrs.space', '/');
    }
}
