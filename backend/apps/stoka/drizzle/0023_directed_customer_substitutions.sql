CREATE TABLE IF NOT EXISTS product_customer_substitutions (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  substitute_product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  substitution_priority integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, product_id, substitute_product_id),
  CHECK(product_id <> substitute_product_id)
);
--> statement-breakpoint
INSERT INTO product_customer_substitutions
  (id, customer_id, product_id, substitute_product_id, substitution_priority)
SELECT
  'PCS-' || requested.customer_id || '-' || requested.product_id || '-' || substitute.product_id,
  requested.customer_id,
  requested.product_id,
  substitute.product_id,
  substitute.substitution_priority
FROM product_customer_bindings requested
JOIN products requested_product
  ON requested_product.id = requested.product_id
JOIN product_customer_bindings substitute
  ON substitute.customer_id = requested.customer_id
 AND substitute.product_id <> requested.product_id
 AND substitute.is_substitutable = true
JOIN products substitute_product
  ON substitute_product.id = substitute.product_id
 AND substitute_product.product_family = requested_product.product_family
WHERE requested.is_substitutable = true
ON CONFLICT(customer_id, product_id, substitute_product_id) DO NOTHING;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_substitutions_customer_product
  ON product_customer_substitutions(customer_id, product_id, substitution_priority);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_customer_substitutions_substitute
  ON product_customer_substitutions(customer_id, substitute_product_id);
