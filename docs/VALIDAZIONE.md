# Validazione

Ogni prova confronta l'app con una verità nota **in partenza**, non con ciò che l'app stessa dichiara.
Marcatura: *misurato* = numero uscito da una prova; *derivato* = segue da un conto; *ipotesi* = da verificare sul campo.

## 1. Nucleo (`npm test`)

L'audio è sintetico (`tests/synth.js`): si decidono gli istanti dei colpi, con un'imprecisione umana di
10 ms, e da quelli si genera il suono di cassa, tuba, rullante e rumore. L'oracolo è la lista degli istanti.

| Cosa | Perché (rigore) | Intuizione | Esito (misurato) |
|---|---|---|---|
| Colpi, cassa sola | Filtro 30-160 Hz ed energia su 20 ms; istante a metà salita, quindi indipendente dalla forza | Si guarda quando il suono «si alza», non quanto è forte | 0 mancati, 0 falsi; dispersione 0,6 ms |
| Colpi con la banda | Tuba 22 e 16 dB sotto la cassa: stessa zona di frequenza, è il disturbo peggiore | La tuba è bassa come la cassa: la distingue solo il volume | 0 mancati; a 16 dB fino a 6 falsi su 60, BPM entro 0,8 |
| Microfono saturo | Il tamburo a contatto supera il fondo scala | Il telefono è *sopra* la cassa: distorcerà | 0 mancati, 0 falsi |
| Forte → piano | Il riferimento di volume decade in 4 s | Dopo un fortissimo l'orecchio si riabitua | 3 colpi persi su 60 |
| BPM 86-150 | Pendenza della retta sugli ultimi 8 passi | Media su più passi: l'errore del singolo colpo si diluisce | errore massimo 1,4 BPM |
| Un colpo ogni due passi, raddoppi, colpi saltati | I colpi si contano per *numero di passo*: un passo vuoto non cambia la pendenza | Se manchi un gradino la scala non cambia inclinazione | sempre 120, mai 60 |
| Rallentando 120 → 108 | La retta su 8 passi è centrata circa 4 passi fa | Un po' di ritardo è il prezzo della stabilità | scarto massimo 1,6 BPM |
| Cambio improvviso | Tre colpi fuori passo ma regolari fra loro: nuovo aggancio | «Non sono io a sbagliare, è cambiato il tempo» | assestato in 4-7 colpi |
| Colpi casuali | 300 sequenze senza senso: il BPM resta un numero finito e plausibile | Qualunque cosa succeda, lo schermo non impazzisce | superata |
| Mani, senza cassa | Seconda banda (250-6000 Hz) con soglia 8 volte più bassa; vale finché la cassa non dà un tempo, o dopo 8 s senza cassa | Un orecchio per il tamburo, uno per tutto il resto | 0 mancati su 50 anche con battiti molto deboli, al più 1 falso; errore massimo 1,0 BPM |
| Cassa dopo le mani o la banda | Dal primo aggancio della cassa si ignorano gli altri suoni | Quando parte il tamburo, si ascolta solo lui | dal decimo colpo BPM entro 1,5 |
| Guida | Suonatore simulato che corregge una parte dello scarto col click | Come una persona: un po' alla volta | 110 → 120 in 43 s; se non segue, la guida resta con lui (massimo 114 per chi tiene 110) |
| Palla: fase zero su ogni passo | La posizione dipende dalla stessa griglia dei click, anche quando il tempo cambia | Palla e click non possono raccontare due tempi diversi | superata |
| Precisione dichiarata | 200 colpi con scarto 30 ms e dispersione 20 ms noti: l'app deve ritrovarli | Prima di fidarsi del righello si misura una cosa di lunghezza nota | entro 5 ms |
| Ritardo cuffie | Mediana degli scarti colpo-click; rifiuto se dispersi | Batti sul click: la differenza è il ritardo | 0-400 ms, errore entro 15 ms |

Difetti trovati da queste prove e corretti: BPM non valido (`NaN`) con colpi ravvicinati o dopo un silenzio;
nessun aggancio vicino a 158 BPM; soglia «sorda» dopo un forte.

Un criterio è stato cambiato in corsa: con tuba a 16 dB si chiedeva al massimo 1 colpo falso. Ora se ne
ammettono 8 su 60, ma si pretende che il BPM resti entro 1,5: è il BPM la cosa che conta.

## 2. App intera in Chrome (`npm run test:e2e`), 68 prove

- **File audio nel microfono.** Percorso reale fino allo schermo. Oracolo: primo campione sopra soglia nel
  segnale grezzo, calcolato fuori dall'app. Click (più ritardo cuffie) entro 26 ms dai colpi veri.
- **Suonatore ad anello chiuso.** Sente i click con un ritardo noto e risponde. Sale 110-112-114-116; quando
  rallenta a 106 la guida lo raggiunge e torna in fase entro 40 ms.
- **Ritardo cuffie.** Vero 233 ms, misurato 255: i 22 ms in più sono il microfono, ed è giusto che ci siano,
  perché anche il colpo passa da lì.
- **Palla sui colpi veri.** Si osserva la palla da fuori (posizione sullo schermo, fotogramma per fotogramma) e
  si confronta il contatto, più i 40 ms di anticipo, coi colpi nel segnale grezzo: mediana 9 ms, massimo 31.
- **Solo con gli occhi.** Click spento; il suonatore simulato riceve soltanto gli istanti in cui la palla
  rimbalza. Sale da 110 a 116, nessun click emesso. Dimostra che lo schermo *contiene* il tempo giusto, non che
  una persona riesca a seguirlo: quello lo dice solo la prova 5 qui sotto.
- **Resto.** Interruzione e ripresa, microfono negato, scelta del microfono con le AirPods, comandi, limiti,
  memoria, cinque formati di schermo, avvio e ascolto senza rete, microfono davvero spento.

Difetti trovati e corretti: errore durante il cambio di microfono; misura del ritardo rifiutata a chi parte
fuori fase. Con 10 click di riscaldamento invece di 4: 0 rifiuti su 900 simulazioni.

### Prima prova sul telefono, 26 dicembre: fallita

Con mani e video di una marcia lo schermo restava su «Suona». Causa (misurata su audio sintetico): si ascoltava
solo sotto i 160 Hz, dove un battito di mani è almeno 10 volte sotto soglia: 0 colpi su 60. Le prove usavano
solo la cassa, quindi non potevano accorgersene. Corretto col doppio ascolto; ora lo schermo distingue «Suona»,
«Ti sento» (colpi non regolari) e «Il microfono è muto» (nessun segnale).

## 3. Cosa NON è verificato

Sono ipotesi finché non si prova sul telefono vero, sopra una cassa vera.

1. **iPhone con AirPods.** Safari può non lasciar usare insieme il microfono del telefono e l'uscita Bluetooth.
   *Falsificata se* in alto non compare il microfono dell'iPhone, o il click esce dall'altoparlante.
2. **Volume del click** in mezzo alla banda. *Falsificata se* non si sente.
3. **Banda vera.** Il suono di prova è sintetico. *Falsificata se* il numero salta mentre si suona regolari.
4. **Schermo acceso** per tutta la sfilata, e durata della batteria.
5. **Andare a tempo solo guardando.** Perché una palla e non un lampo: il lampo si vede quando il colpo è già
   passato, la caduta invece fa prevedere il contatto, come chi prende una palla al volo.
   Prova: un minuto di guida con «Click in cuffia» spento, guardando la palla; un minuto col click acceso, senza
   guardare. Dopo ognuno, Impostazioni → «Ultima guida». *Falsificata se* col solo schermo la dispersione (±) è
   molto più grande che col click, o se l'app segnala che la guida è stata persa.
6. **Anticipo della palla, 40 ms** (`SCREEN_LEAD` in `app.js`): stima per schermo più microfono. *Falsificata se*
   «di solito N ms prima/dopo» resta lontano da zero in più prove: si corregge la costante di altrettanto.

Prova in dieci minuti, a casa: (a) AirPods collegate, avvia, leggi il nome del microfono in alto;
(b) Impostazioni, «Misura il ritardo»; (c) suona a tempo e tocca il numero: il click deve cadere sui colpi;
(d) rallenta apposta: compare «Accelera», poi il click ti raggiunge; (e) modalità aereo, chiudi e riapri.

## 4. Limiti noti

- Misura colpi, non brani: il tempo di una registrazione musicale non è garantito.
- Sotto 80 BPM (marce funebri) mostra il doppio; vicino a 80 e a 160 può scegliere l'ottava sbagliata.
- Durante un rallentando il numero arriva con circa 2 secondi di ritardo (derivato: metà finestra).
