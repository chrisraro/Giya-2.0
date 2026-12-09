import { createClient } from "@/lib/supabase/server";
import { resolveOwnerBusiness } from "@/features/businesses/server/resolve-owner-business";

import type { AddonInput, CategoryInput, ProductInput, ProductStatus, ProductUpdateInput, VariantInput } from "../schemas";
import type {
  MenuCategoryRow,
  ProductAddonRow,
  ProductRow,
  ProductUpdatePatch,
  ProductVariantRow,
} from "../types";

// Repo is the only layer in this feature that touches the Supabase client.
// Every function below returns the raw `{ data, error }` shape the
// supabase-js query builder yields; service.ts is responsible for turning
// that into the { ok } | { ok: false, message } contract the UI expects.
// RLS (supabase/migrations/0007_catalog.sql) is the real authorization
// boundary; the `.eq("business_id", businessId)` scoping below is
// defense-in-depth, not the sole gate.

type Result<T> = { data: T | null; error: { message: string } | null };

// App-layer tenant checks for nested foreign ids. Migration 0008
// (supabase/migrations/0008_catalog_composite_fks.sql) already enforces
// these at the DB level via composite FKs on (product_id, business_id) /
// (category_id, business_id), so a cross-tenant id will be rejected either
// way. These checks exist so that rejection surfaces as a clean
// { ok: false, message: "Product not found." } / "Category not found."
// instead of a raw Postgres foreign-key-violation error bubbling up.

async function productExistsForBusiness(businessId: string, productId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .select("id")
    .eq("id", productId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();

  // A failed read must not surface as "Product/Category not found."
  if (error) throw new Error(`menu existence check failed: ${error.message}`);

  return data !== null;
}

async function categoryExistsForBusiness(businessId: string, categoryId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .select("id")
    .eq("id", categoryId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();

  // A failed read must not surface as "Product/Category not found."
  if (error) throw new Error(`menu existence check failed: ${error.message}`);

  return data !== null;
}

// resolveOwnerBusiness used to live here; it is now shared across feature
// slices (menu, campaigns, ...) at
// src/features/businesses/server/resolve-owner-business.ts. Re-exported so
// existing imports of `repo.resolveOwnerBusiness` (actions.ts, menu.test.ts)
// keep working unchanged.
export { resolveOwnerBusiness };

export async function listCategories(businessId: string): Promise<Result<MenuCategoryRow[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .select("*")
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .order("sort", { ascending: true });

  return { data, error };
}

export async function listProducts(businessId: string): Promise<Result<ProductRow[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .order("sort", { ascending: true });

  return { data, error };
}

export async function listVariants(productId: string): Promise<Result<ProductVariantRow[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_variants")
    .select("*")
    .eq("product_id", productId)
    .is("deleted_at", null)
    .order("sort", { ascending: true });

  return { data, error };
}

export async function listAddons(productId: string): Promise<Result<ProductAddonRow[]>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_addons")
    .select("*")
    .eq("product_id", productId)
    .is("deleted_at", null)
    .order("sort", { ascending: true });

  return { data, error };
}

export async function insertCategory(
  businessId: string,
  input: CategoryInput,
): Promise<Result<MenuCategoryRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .insert({
      business_id: businessId,
      name: input.name,
      description: input.description ?? null,
      sort: input.sort ?? 0,
    })
    .select()
    .single();

  return { data, error };
}

export async function renameCategory(
  businessId: string,
  categoryId: string,
  name: string,
): Promise<Result<MenuCategoryRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .update({ name })
    .eq("id", categoryId)
    .eq("business_id", businessId)
    .select()
    .single();

  return { data, error };
}

export async function reorderCategory(
  businessId: string,
  categoryId: string,
  sort: number,
): Promise<Result<MenuCategoryRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .update({ sort })
    .eq("id", categoryId)
    .eq("business_id", businessId)
    .select()
    .single();

  return { data, error };
}

export async function archiveCategory(
  businessId: string,
  categoryId: string,
): Promise<Result<MenuCategoryRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("menu_categories")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", categoryId)
    .eq("business_id", businessId)
    .select()
    .single();

  return { data, error };
}

export async function insertProduct(
  businessId: string,
  input: ProductInput,
): Promise<Result<ProductRow>> {
  if (input.categoryId !== null) {
    const exists = await categoryExistsForBusiness(businessId, input.categoryId);
    if (!exists) return { data: null, error: { message: "Category not found." } };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .insert({
      business_id: businessId,
      name: input.name,
      description: input.description ?? null,
      base_price_centavos: input.basePriceCentavos,
      category_id: input.categoryId,
      status: input.status,
      is_available: input.isAvailable,
      images: input.images,
      availability: input.availability ?? {},
    })
    .select()
    .single();

  return { data, error };
}

export async function updateProduct(
  businessId: string,
  productId: string,
  input: ProductUpdateInput,
): Promise<Result<ProductRow>> {
  if (input.categoryId !== undefined && input.categoryId !== null) {
    const exists = await categoryExistsForBusiness(businessId, input.categoryId);
    if (!exists) return { data: null, error: { message: "Category not found." } };
  }

  const supabase = await createClient();

  const patch: ProductUpdatePatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description ?? null;
  if (input.basePriceCentavos !== undefined) patch.base_price_centavos = input.basePriceCentavos;
  if (input.categoryId !== undefined) patch.category_id = input.categoryId;
  if (input.status !== undefined) patch.status = input.status;
  if (input.isAvailable !== undefined) patch.is_available = input.isAvailable;
  if (input.images !== undefined) patch.images = input.images;
  if (input.availability !== undefined) patch.availability = input.availability;

  const { data, error } = await supabase
    .from("products")
    .update(patch)
    .eq("id", productId)
    .eq("business_id", businessId)
    .select()
    .single();

  if (error) return { data: null, error };

  // updateProduct is the generic path the `updateProduct` action uses, and a
  // caller can flip status to 'hidden' through it (not just the dedicated
  // setProductStatus below). Cascade there too - see cascadeHideChildren's
  // comment for why this matters.
  if (input.status === "hidden") {
    const cascadeError = await cascadeHideChildren(productId);
    if (cascadeError) return { data: null, error: cascadeError };
  } else if (input.status !== undefined && !data.deleted_at) {
    const restoreError = await restoreChildren(productId);
    if (restoreError) return { data: null, error: restoreError };
  }

  return { data, error: null };
}

// RLS mitigation (see .superpowers/sdd task-3 brief, docs/10-architecture/
// 12-multi-tenancy-rls.md): product_variants_public_select and
// product_addons_public_select only check `is_available` + `deleted_at`,
// never the parent product's `status`/`deleted_at`. So a hidden or archived
// product's children would otherwise still leak through the public
// consumer-menu read. Cascade `is_available = false` to a product's live
// variants/addons in the same logical operation whenever the product
// becomes non-public (hidden or archived). The reverse is restoreChildren
// below, run when a live product's status moves back to a public one.
// Returns null on success, or an error to propagate when either child update
// fails. Both updates are awaited via Promise.all and their results checked
// individually - the caller must not report ok:true if either one errored,
// since that would silently leave a hidden/archived product's children
// visible on the public menu (the exact leak this cascade exists to close).
async function cascadeHideChildren(productId: string): Promise<{ message: string } | null> {
  const supabase = await createClient();
  const [variantsResult, addonsResult] = await Promise.all([
    supabase.from("product_variants").update({ is_available: false }).eq("product_id", productId),
    supabase.from("product_addons").update({ is_available: false }).eq("product_id", productId),
  ]);

  if (variantsResult.error) {
    return { message: `Failed to hide product variants: ${variantsResult.error.message}` };
  }
  if (addonsResult.error) {
    return { message: `Failed to hide product add-ons: ${addonsResult.error.message}` };
  }

  return null;
}

// Undoes cascadeHideChildren when a product's status moves to a public one
// ('active' / 'sold_out'). This used to be skipped on purpose, "so a merchant
// doesn't resurrect a variant they'd manually 86'd" - but the app has no
// per-variant or per-add-on availability toggle (they can only be added or
// removed), so the cascade is the ONLY thing that ever sets a child's
// is_available to false. Skipping the restore meant hide-then-unhide left the
// product on the public menu with its sizes and add-ons gone for good, while
// the portal still listed them. If a per-child toggle is ever added, this must
// start remembering which children the cascade switched off.
// Callers must not run it for an archived product: archived rows stay
// non-public, and the children's public RLS policy only checks is_available.
async function restoreChildren(productId: string): Promise<{ message: string } | null> {
  const supabase = await createClient();
  const [variantsResult, addonsResult] = await Promise.all([
    supabase
      .from("product_variants")
      .update({ is_available: true })
      .eq("product_id", productId)
      .is("deleted_at", null),
    supabase
      .from("product_addons")
      .update({ is_available: true })
      .eq("product_id", productId)
      .is("deleted_at", null),
  ]);

  if (variantsResult.error) {
    return { message: `Failed to restore product variants: ${variantsResult.error.message}` };
  }
  if (addonsResult.error) {
    return { message: `Failed to restore product add-ons: ${addonsResult.error.message}` };
  }

  return null;
}

export async function setProductStatus(
  businessId: string,
  productId: string,
  status: ProductStatus,
): Promise<Result<ProductRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .update({ status })
    .eq("id", productId)
    .eq("business_id", businessId)
    .select()
    .single();

  if (error) return { data: null, error };

  if (status === "hidden") {
    const cascadeError = await cascadeHideChildren(productId);
    if (cascadeError) return { data: null, error: cascadeError };
  } else if (!data.deleted_at) {
    const restoreError = await restoreChildren(productId);
    if (restoreError) return { data: null, error: restoreError };
  }

  return { data, error: null };
}

export async function archiveProduct(
  businessId: string,
  productId: string,
): Promise<Result<ProductRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", productId)
    .eq("business_id", businessId)
    .select()
    .single();

  if (error) return { data: null, error };

  const cascadeError = await cascadeHideChildren(productId);
  if (cascadeError) return { data: null, error: cascadeError };

  return { data, error: null };
}

export async function toggleProductAvailability(
  businessId: string,
  productId: string,
  isAvailable: boolean,
): Promise<Result<ProductRow>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("products")
    .update({ is_available: isAvailable })
    .eq("id", productId)
    .eq("business_id", businessId)
    .select()
    .single();

  return { data, error };
}

export async function addVariant(
  businessId: string,
  productId: string,
  input: VariantInput,
): Promise<Result<ProductVariantRow>> {
  const exists = await productExistsForBusiness(businessId, productId);
  if (!exists) return { data: null, error: { message: "Product not found." } };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_variants")
    .insert({
      business_id: businessId,
      product_id: productId,
      name: input.name,
      price_centavos: input.priceCentavos,
    })
    .select()
    .single();

  return { data, error };
}

export async function removeVariant(
  businessId: string,
  variantId: string,
): Promise<Result<null>> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("product_variants")
    .delete()
    .eq("id", variantId)
    .eq("business_id", businessId);

  return { data: null, error };
}

export async function addAddon(
  businessId: string,
  productId: string,
  input: AddonInput,
): Promise<Result<ProductAddonRow>> {
  const exists = await productExistsForBusiness(businessId, productId);
  if (!exists) return { data: null, error: { message: "Product not found." } };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_addons")
    .insert({
      business_id: businessId,
      product_id: productId,
      name: input.name,
      price_delta_centavos: input.priceDeltaCentavos,
    })
    .select()
    .single();

  return { data, error };
}

export async function removeAddon(businessId: string, addonId: string): Promise<Result<null>> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("product_addons")
    .delete()
    .eq("id", addonId)
    .eq("business_id", businessId);

  return { data: null, error };
}
