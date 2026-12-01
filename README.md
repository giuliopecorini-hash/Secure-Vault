# Personal Secure Vault

Web app installabile (PWA) per iPhone: archivio personale cifrato di record **Titolo + Note**, funzionante senza connessione. Nessun dato lascia il dispositivo.

## Contenuto della cartella

| File | Funzione |
|---|---|
| `index.html` | Struttura delle schermate |
| `css/app.css` | Grafica (tema chiaro e scuro automatico) |
| `js/app.js` | Interfaccia e flussi (accesso, elenco, modifica, impostazioni, CSV) |
| `js/store.js` | Archiviazione locale (IndexedDB), accesso, recupero, protezione dai tentativi |
| `js/crypto.js` | Cifratura (AES-256-GCM, PBKDF2-SHA256 600.000 iterazioni, HKDF per la PassKey) |
| `js/csv.js` | Lettura e scrittura CSV (`Title,Notes`, UTF-8) |
| `sw.js` | Funzionamento offline |
| `manifest.webmanifest`, `icons/` | Installazione sulla schermata Home |

Nessuna libreria esterna e nessuna richiesta di rete: tutto il codice è in questi file.

## Pubblicazione gratuita su GitHub Pages (da Windows, senza installare nulla)

1. Crea un account gratuito su <https://github.com> e attiva la **verifica in due passaggi**: chi controlla l'account controlla il codice dell'app.
2. In alto a destra **+ → New repository**:
   - Repository name: `secure-vault` (o un altro nome a scelta)
   - Visibilità: **Public** (necessaria per GitHub Pages gratuito; il codice è pubblico, i dati no)
   - Premi **Create repository**.
3. Nella pagina del repository vuoto clicca **uploading an existing file**.
4. Apri questa cartella in Esplora file, seleziona **tutto il contenuto** (cartelle `css`, `icons`, `js` e i file `index.html`, `sw.js`, `manifest.webmanifest`, `README.md`) e trascinalo nella pagina. Premi **Commit changes**.
5. Vai in **Settings → Pages**. In "Build and deployment" scegli *Source: Deploy from a branch*, *Branch: main*, cartella */ (root)* e premi **Save**.
6. Dopo 1–2 minuti l'indirizzo compare in cima alla pagina, nel formato:
   `https://NOME-UTENTE.github.io/secure-vault/`
7. Aprilo nel browser per verificare che compaia la schermata "Configura l'accesso". Poi invia l'indirizzo al cliente insieme alla `GUIDA_CLIENTE`.

> Se vuoi provare l'app dal PC, i dati creati lì restano solo nel browser del PC e non si mescolano con quelli dell'iPhone.

## Aggiornare l'app in futuro

1. Modifica i file.
2. In `sw.js` aumenta il numero di versione (es. `psv-v1.0.0` → `psv-v1.0.1`). Senza questo passaggio l'iPhone continua a usare la versione in memoria.
3. Ricarica i file modificati su GitHub (**Add file → Upload files**).
4. Sull'iPhone l'aggiornamento arriva alla prima apertura con connessione ed è attivo dall'apertura successiva. I dati non vengono toccati.

## Note di sicurezza

- Una chiave casuale AES-256 cifra tutti i record. Questa chiave è salvata due volte: una protetta dalla password e una dalla risposta di recupero, entrambe tramite PBKDF2-SHA256 con 600.000 iterazioni. Password e risposta non vengono mai memorizzate.
- **PassKey (facoltativa; su iPhone si conferma con Face ID):** una passkey WebAuthn con estensione PRF (iOS 18+, Portachiavi iCloud) restituisce, solo dopo il riconoscimento, un segreto da cui si deriva con HKDF-SHA256 una terza chiave che avvolge la stessa DEK. Sul dispositivo restano salvati solo l'identificativo della passkey, i sali e la chiave avvolta. La passkey è legata al dominio di pubblicazione: se l'app cambia indirizzo, la PassKey va riattivata. Cambio e recupero password non invalidano la PassKey.
- Dopo 5 tentativi errati (password o risposta) l'accesso viene sospeso per 30 secondi; l'attesa raddoppia a ogni ulteriore errore, fino a un massimo di 15 minuti.
- Il blocco è immediato quando l'app passa in background. Una modifica non salvata viene conservata cifrata e riproposta al successivo accesso.
- La risposta di recupero ignora maiuscole e spazi in eccesso. La sicurezza complessiva dipende dalla più debole tra password e risposta.
- Il CSV esportato **non è cifrato**: va trattato come un documento riservato.
- Se si dimenticano sia la password sia la risposta, i dati non sono recuperabili (se non da un CSV esportato in precedenza).
