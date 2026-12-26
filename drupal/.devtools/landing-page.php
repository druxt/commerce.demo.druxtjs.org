<?php

/**
 * @file
 * Kickstart's landing page, readable by a visitor and without its gallery.
 *
 * Run by provision, before brand-split.php. nuxt/mock/record.sh runs both too,
 * so the mock's landing page is this one. Safe to run again.
 */

$etm = \Drupal::entityTypeManager();

// Layout Builder inline blocks are non-reusable, so Drupal resolves their
// view access through a host entity looked up in `inline_block_usage`. The
// Kickstart demo recipe writes the layout sections without ever registering
// that usage, leaving the table empty, so every inline block returns
// "Non-reusable blocks must set an access dependency for access control" and
// a decoupled frontend can read the page's structure but none of its content.
//
// This walks the layouts and registers what the recipe did not, using core's
// own usage service rather than writing to the table directly.
$usage = \Drupal::service('inline_block.usage');
$registered = 0;
foreach (['node', 'commerce_product'] as $type) {
  foreach ($etm->getStorage($type)->loadMultiple() as $entity) {
    if (!$entity->hasField('layout_builder__layout')) {
      continue;
    }
    foreach ($entity->get('layout_builder__layout')->getSections() as $section) {
      foreach ($section->getComponents() as $component) {
        $configuration = $component->get('configuration');
        if (str_starts_with($configuration['id'] ?? '', 'inline_block:') && !empty($configuration['block_id'])) {
          $usage->addUsage((int) $configuration['block_id'], $entity);
          $registered++;
        }
      }
    }
  }
}
if (!$registered) {
  throw new \RuntimeException('No inline block usage was registered. The layouts carry inline blocks, so the frontend could read none of their content.');
}

// The "Gallery" section is four unrelated stock photographs.
$pages = $etm->getStorage('node')->loadByProperties(['type' => 'cklb_landing_page']);
$node = reset($pages);
if (!$node) {
  throw new \RuntimeException("Kickstart's landing page is not on the site.");
}
$layout = $node->get('layout_builder__layout');
foreach (array_reverse($layout->getSections(), TRUE) as $delta => $section) {
  if (($section->getLayoutSettings()['label'] ?? '') === 'Gallery') {
    $layout->removeSection($delta);
  }
}
$node->save();
echo "$registered inline block usages registered\n";
