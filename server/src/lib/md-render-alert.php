<?php

declare(strict_types=1);

/**
 * コールアウトの描き分け(段 22。lib/md-render.php の km_md_render だけが、commonmark を読んだあとに読む)。
 * 引用に km_md_transform が付けた印(km_alert)があれば .markdown-alert で描き、無ければ今までどおりの引用。
 */

use League\CommonMark\Node\Node;
use League\CommonMark\Renderer\ChildNodeRendererInterface;
use League\CommonMark\Renderer\NodeRendererInterface;
use League\CommonMark\Util\HtmlElement;

final class KmMdAlertRenderer implements NodeRendererInterface
{
    public function __construct(private readonly NodeRendererInterface $fallback, private readonly string $lang)
    {
    }

    public function render(Node $node, ChildNodeRendererInterface $childRenderer): \Stringable|string|null
    {
        $alert = $node->data->has('km_alert') ? $node->data->get('km_alert') : null;
        if (!is_array($alert) || !isset(KM_MD_ALERT_ICONS[$alert['type'] ?? ''])) {
            return $this->fallback->render($node, $childRenderer);
        }
        $type = (string) $alert['type'];
        $title = (string) ($alert['title'] ?? '') !== '' ? (string) $alert['title'] : KM_MD_ALERT_TITLES[$this->lang][$type];
        $icon = '<svg class="octicon octicon-' . $type . ' mr-2" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="' . KM_MD_ALERT_ICONS[$type] . '"></path></svg>';
        $inner = $childRenderer->renderNodes($node->children());

        return new HtmlElement('div', ['class' => 'markdown-alert markdown-alert-' . $type, 'dir' => 'auto'],
            "\n" . '<p class="markdown-alert-title" dir="auto">' . $icon . htmlspecialchars($title, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p>' . "\n" . $inner . "\n");
    }
}
