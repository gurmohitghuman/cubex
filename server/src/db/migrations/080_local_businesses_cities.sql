-- A local business table's way of finding businesses (services/local-create.ts), picked when it is made:
-- 'areas', Google Maps' search, up to 100 businesses a place (migration 079's tables), or 'cities', every
-- business of a Google Maps category in each city (an async job a city: mapsdata.web.scrape.job.start). A city
-- search buys its emails again whenever it runs, so Find businesses on a 'cities' table searches only the cities
-- with no result yet (services/local-find.ts). category: the Google Maps category a 'cities' table's Searches rows
-- take when their Search is empty ("Plumber"; null for 'areas').
ALTER TABLE local_businesses ADD COLUMN mode TEXT NOT NULL DEFAULT 'areas' CHECK (mode IN ('areas', 'cities'));
ALTER TABLE local_businesses ADD COLUMN category TEXT;
