-- 14 Mar itinerary PDF now available (QUOTATION_MAR14_GA_LIBURAN_SYAWAL.pdf).
-- Existing catalog rows were seeded with itinerary_url null; point them at the
-- public PDF so AI sends flyer + itinerary like every other package.
update public.ai_catalog_items
set itinerary_url = '/paket/mar14.pdf'
where code = 'mar14'
  and (itinerary_url is null or itinerary_url = '');
