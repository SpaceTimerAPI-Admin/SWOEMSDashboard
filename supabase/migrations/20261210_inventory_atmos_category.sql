-- Inventory: add the Atmos category as an option when adding items.
insert into inventory_categories (name) values ('Atmos')
on conflict (name) do nothing;
