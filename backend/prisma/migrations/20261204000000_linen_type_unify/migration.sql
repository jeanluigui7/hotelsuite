-- Unificación de categorías de ropa (LinenItem.type).
-- El motor de reposición empareja la categoría de la prenda (LinenItem.type) contra el
-- nombre de la dotación (RoomTypeDotacion.name) con comparación EXACTA de string. El catálogo
-- tenía grafías duplicadas del mismo tipo ("Sabana"/"Sabanas", "Toalla"/"Toallas", "Toallas F-TEST"),
-- lo que fragmentaba el stock reponible y rompía la conciliación contra la dotación.
--
-- Esta migración normaliza SOLO la columna `type` a la grafía canónica que usa la dotación
-- ("Sabanas", "Toallas"). NO altera cantidades, ni stock, ni movimientos: es una corrección
-- de etiqueta de categoría. Idempotente (vuelve a correr sin efecto).

UPDATE [LinenItem] SET [type] = 'Sabanas' WHERE [type] IN ('SABANA', 'Sabana', 'SABANAS');
UPDATE [LinenItem] SET [type] = 'Toallas' WHERE [type] IN ('TOALLA', 'Toalla', 'TOALLAS', 'Toallas F-TEST');
UPDATE [LinenItem] SET [type] = 'Edredon'  WHERE [type] IN ('EDREDON', 'Edredones', 'EDREDONES');
