<?php

declare(strict_types=1);

namespace Drupal\commerce_demo_live\Field;

use Drupal\Core\Field\FieldItemList;
use Drupal\Core\TypedData\ComputedItemListTrait;

/**
 * A variation's available stock, asked of the stock service when read.
 */
final class StockItemList extends FieldItemList {

  use ComputedItemListTrait;

  /**
   * {@inheritdoc}
   */
  protected function computeValue(): void {
    $variation = $this->getEntity();
    $level = NULL;
    if (!$variation->isNew() && \Drupal::hasService('commerce_stock.service_manager')) {
      try {
        $manager = \Drupal::service('commerce_stock.service_manager');
        $service = $manager->getService($variation);
        $context = $manager->getContext($variation);
        $checker = $service->getStockChecker();
        // Always in stock has no level: NULL, which never reads as sold out.
        if (!$checker->getIsAlwaysInStock($variation)) {
          $locations = $service->getConfiguration()->getAvailabilityLocations($context, $variation);
          $level = (int) $checker->getTotalStockLevel($variation, $locations);
        }
      }
      catch (\Throwable $e) {
        $level = NULL;
      }
    }
    $this->list[0] = $this->createItem(0, $level);
  }

}
