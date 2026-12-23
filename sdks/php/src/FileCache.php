<?php

declare(strict_types=1);

namespace Multivrs;

/** In files of this server's own user. */
final class FileCache implements Cache
{
    private string $folder;

    public function __construct(?string $folder = null)
    {
        $user = function_exists('posix_geteuid') ? posix_geteuid() : get_current_user();
        $this->folder = $folder ?? sys_get_temp_dir() . "/multivrs-$user";
    }

    public function get(string $name): ?string
    {
        // Anyone could have made a folder there first; only ours will do.
        if (!is_dir($this->folder) || (function_exists('posix_geteuid') && fileowner($this->folder) !== posix_geteuid())) {
            return null;
        }
        $text = @file_get_contents($this->path($name));
        [$until, $value] = explode("\n", $text ?: '0', 2) + [1 => null];
        return (int) $until > time() ? $value : null;
    }

    public function set(string $name, string $value, int $seconds): void
    {
        if (!is_dir($this->folder)) {
            @mkdir($this->folder, 0700);
        }
        $new = @tempnam($this->folder, 'new');
        if ($new !== false && @file_put_contents($new, time() + $seconds . "\n" . $value) !== false) {
            @rename($new, $this->path($name));
        }
    }

    private function path(string $name): string
    {
        return $this->folder . '/' . hash('sha256', $name);
    }
}
