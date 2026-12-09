# Foto a Dúo

Una cabina de fotos remota para dos personas. Quien crea la sala hace las tres tomas primero. Cuando termina, la otra persona ve cada pose de referencia junto a su propia cámara y puede recrearla. Cada quien puede repetir su toma antes de guardarla. Al final, las dos personas pueden descargar la tira en JPG.

Si ya publicaste la versión anterior, ejecuta el `supabase.sql` actualizado en el mismo proyecto y después reemplaza `index.html`, `app.js` y `styles.css` en tu repositorio. Conserva los datos de tu `config.js`. Crea una sala nueva para usar las tomas por turnos.

## Configurar Supabase

1. Crea un proyecto en [Supabase](https://supabase.com/dashboard) para la cabina.
2. En **SQL Editor → New query**, pega todo el contenido de `supabase.sql` y pulsa **Run**. El script crea las tablas privadas, la función que usa la página y el trabajo de limpieza.
3. Copia la URL del proyecto y su **Publishable key** desde **Connect** o desde **Settings → API Keys**.
4. Abre `config.js` y rellena los dos valores con tus datos.

```js
window.FOTO_DUO_CONFIG = {
  supabaseUrl: "https://TU-PROYECTO.supabase.co",
  supabaseKey: "sb_publishable_TU_CLAVE",
};
```

Usa únicamente la clave publicable `sb_publishable_…` en `config.js`.

## Publicar en GitHub Pages

1. Extrae el ZIP y sube sus archivos a la raíz de un repositorio nuevo. `index.html` debe quedar en el primer nivel.
2. En **Settings → Pages**, elige **Deploy from a branch**, selecciona `main` y `/ (root)`, y guarda.
3. Abre la URL HTTPS que aparece en **Pages**. Pulsa **Crear sala**, copia la invitación y ábrela en otro dispositivo o en una ventana privada para probar el segundo lugar.

Para revisar la página antes de publicarla, abre una terminal en esa carpeta, ejecuta `python -m http.server 8000` y entra en `http://localhost:8000`. Usa dos ventanas independientes para probar el flujo con Supabase configurado.

## Cómo funcionan las fotos

- **Primera persona.** Pulsa **Crear sala**, activa la cámara, toma tres fotos y confirma cada una con **Usar esta foto**. Puedes copiar y enviar el enlace antes o después de tomar tus fotos.
- **Segunda persona.** Abre la invitación. Cuando estén guardadas las tres fotos, activa tu cámara. Reproduce la pose de la izquierda y toma tu foto. Al guardarla, aparece la siguiente pose de referencia.
- La sala tiene dos lugares. Comparte la invitación directamente con quien vas a posar.
- El acceso a la sala vence 30 minutos después de crearla. El trabajo de limpieza elimina las salas vencidas y sus fotos al siguiente ciclo, programado cada minuto.
- Cada tira tiene tres filas. En cada fila, la pose de referencia aparece a la izquierda y la de la segunda persona a la derecha.
- La primera persona puede volver a abrir el enlace en el mismo navegador para descargar la tira después de que termine la segunda, mientras la sala siga vigente.
