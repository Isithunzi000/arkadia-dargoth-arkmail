# Protokół poczty Arkadii — specyfikacja dla ArkMail (i przyszłych portów)

Źródła prawdy: zanonimizowane logi gry (`tests/fixtures/*.json`),
`arkadia.rpg.pl/help/command/*`, wiki `Poczta`, kod klienta Dargoth
(`poczta.ts`, `letter.ts` — MIT). Reguły odtworzone z historycznych
fixture'ów są przypięte testami. Nowsze reguły potwierdzone osobnymi
logami mają opisany zakres dowodu i przed zmianą kodu wymagają własnych
testów. Przykładowe tematy, daty i aliasy w dokumencie są randomowe —
nie pochodzą z żadnej postaci.

## Warstwy protokołu

1. **Komendy globalne** — działają wszędzie: `listy [skrzynka] [filtry]`,
   `napisz list`, `przeczytaj list N` / `list N`, `doslij`, `aliasy pocztowe`,
   `poczta`, `wyslij zwierze`, `opcje poczta wlacz|wylacz`.
2. **Pager** — po `przeczytaj list N` serwer wchodzi w tryb pagera:
   prompt `[1-50 adefFhHmnqrsRux.!?-+<>] (aktualny: N) -- ` konsumuje
   WSZYSTKIE linie wejścia gracza aż do `q`. Tu żyją: usuwanie (`d`),
   oznaczanie (`-`/`+`), forward (`f`/`F`), doslij (`a`), notatki (`n`),
   nawigacja (`<`/`>`/numer). **Blokuje linię komend — stąd efemeryczne
   sesje pagerowe w ArkMail (otwórz → akcja → `q`, ~1 s).**
3. **Edytor** — po `napisz list` (i promptach adresat/temat/DW) serwer
   wchodzi w tryb edytora: każda linia to treść listu, `**` kończy,
   `~?`/`~h` pomoc, `~q` porzuca, `~l`/`~L` pokazuje treść,
   `~dw`/`~udw` dodaje DW/UDW.

### Reconnect a pager i edytor

- Kontrolowana próba pełnego ponownego zalogowania potwierdziła, że po
  przerwaniu pisania listu poza pluginem i powrocie do gry zdalny
  pager/edytor nie był już aktywny.
- ArkMail wykonuje przy reconnect lokalny cleanup bez dodatkowego `q`
  ani `~q`. To zachowanie należy zachować; taka komenda mogłaby trafić
  do nowego kontekstu albo przerwać ręczną sesję gracza.
- Wynik dotyczy pełnego ponownego zalogowania. Nie jest osobnym dowodem
  każdej technicznej odmiany `proxy.session resumed` ani każdego dialogu.
  Test z mockiem WebSocket potwierdza zachowanie pluginu, nie serwera.

## Klasy gmcp_msgs

Linie pocztowe przychodzą z klasami: `mail` (listingi, listy, pager),
`editor.mail` (edytor, numeracja linii), `notification.mail` (nowa poczta).
Część komunikatów ma klasę `other` (np. `Wysylasz ...`).
Klasa jest wskazówką, NIE gwarancją — parser rozpoznaje po treści.

**Uwaga na prefix klienta:** klient Dargoth dokleja `[ POCZTA ] ` do linii
`Masz nowa poczte od X.` (newMail.ts). Logi zapisują tekst PO triggerach.
Parser zawsze najpierw robi `stripClientPrefix`.

## Listing (`listy [skrzynka]`)

```
Listy odebrane:                                  <- naglowek, wariant bez suffixu
Listy wyslane (prezentowane jest pierwsze 50):   <- wariant uciety do 50
 3. *R* Temat: karteczka                         <- wpis: numer desc, *R* = przeczytany
Nadawca: Foo                        Nd, 22 VIII 1999, 01:15:04
 2. Temat: notatka na karteczce                  <- brak *R* = nieprzeczytany
Odbiorcy: Xyzzy                Nd, 22 VIII 1999, 00:31:18   <- wyslane/niewyslane
 2. Temat: liscik (forwardowany)                 <- suffix dla forwardowanych
```

- Numery malejąco (najnowszy najpierw), zakres 1..50.
- `*R*` występuje tylko przy przeczytanych (na `nieprzeczytane` brak).
- Strona `Nadawca:` (odebrane/nieprzeczytane) lub `Odbiorcy:`/`Odbiorca:`
  (wysłane/niewysłane); date od osoby oddziela co najmniej jedna spacja.
  Dluga lista osob bywa skrocona wielokropkiem, a daty moze nie byc.
  Zanonimizowane przypadki niewyslanych potwierdzily, ze zbiorcze `Odbiorcy`
  moze uwzgledniac osoby z UDW przed skroceniem wielokropkiem. Listing nie
  zastepuje odczytu pelnego naglowka `UDW` w szczegolach listu.
- Data: `<DzienTygodnia>, <d> <MiesiacRzymski> <rrrr>, <gg:mm:ss>`
  (np. `Wt, 24 VIII 1999, 00:11:12`).

### Warianty puste

```
Nie masz zadnych nieprzeczytanych listow.              <- skrzynka pusta
Nie masz zadnych niewyslanych listow.
Nie znaleziono zadnych takich wyslanych listow.        <- filtr bez trafien
```

## Szukanie po stronie serwera (`?listy`)

Pelna skladnia z pomocy w grze (`?listy`):

```
listy [nieprzeczytane/otrzymane/wyslane/niewyslane]
      [do kogo] [od kogo]
      [dzis|wczoraj|przedwczoraj | dnia data | przed data | po data]
      [o temacie temat] [o tresci tresc]
```

- Argumenty mozna **dowolnie laczyc**, ale `o temacie` musi byc **ostatnim**
  argumentem — serwer bierze cala reszte linii jako temat (chciwy ogon),
  wiec `o temacie X o tresci Y` traktuje `o tresci Y` jako czesc tematu i
  zwraca pusto; odwrotna kolejnosc (`o tresci X o temacie Y`) dziala, bo
  `o tresci` i daty sa tokenizowane. Wszystkie filtry lacza sie AND.
  Potwierdzone w grze seria komend: daty lacza sie z trescia
  i tematem, wylacznosc `po`/`przed` trzyma w kombinacjach. Plugin toleruje
  linie otoczenia w srodku listingu (np. naglowek skrzynki) — parser
  liniowy je pomija.
- Za kazdym razem zwracane jest **do 50 najnowszych** pasujacych listow.
- `data` = `<d> <miesiac rzymski> <yyyy>` (np. `7 III 2002`); serwer waliduje
  kalendarz (30 II odrzuci).
- Pomoc mowi `otrzymane`, ale `odebrane` tez dziala (zweryfikowane w logach);
  ArkMail uzywa nazw skrzynek `odebrane|wyslane|niewyslane|nieprzeczytane`.
- `odebrane` **zawiera** `nieprzeczytane` — nieprzeczytany list odebrany
  pojawia sie tez na listing odebranych (potwierdzone w grze). Skrzynki
  serwerowe sa pelne od zawsze (serwer nie sprzata skrzynek), wiec liczby
  w obu listingach pokrywaja sie co do nieprzeczytanych.
- `do [kogo]` = adresat (skrzynki wyslane/niewyslane), `od [kogo]` = nadawca
  (odebrane/nieprzeczytane). Serwer i tak akceptuje obie formy, ArkMail
  dobiera wlasciwa po skrzynce.
- Przyklady z pomocy (kanoniczne):
  `listy wyslane do alvina przed 7 III 2002 o temacie pomoc`,
  `listy otrzymane od alvina po 28 V 2005`.
- `od/do [kogo]` to DOKLADNIE jedna osoba i serwer wymaga dopelniacza.
  ArkMail zamienia na male litery wylacznie dla osoby; temat i tresc
  przenosi bez zmian, a rzymskie miesiace zapisuje wielkimi literami.
  Listow wieloodbiorczych (`Odbiorcy: Foo, Bar i Corge`) filtr osoby NIE
  lapie. Dlatego skok z kontaktu (ArkMail) filtruje lokalne archiwum
  podciagiem po stronie listu, a reczna szukajka zostaje serwerowa
  (zawsze aktualne dane).

Przed wysłaniem filtra ArkMail sprawdza wszystkie pola. Osoba może zawierać
wyłącznie litery A-Z i a-z. Temat i treść filtra nie mogą zawierać znaków `;`
ani `#`. Wszystkie daty muszą istnieć w kalendarzu, a początek zakresu nie może
być późniejszy niż jego koniec. Dolna granica `Od dnia` nie może wymagać
przejścia przed rok 1. Te same reguły obowiązują w Listach i Usuwaniu, także
przy wywołaniu handlera bez formularza.

### Semantyka granic dat (zweryfikowane w logach)

- `przed <data>` jest **dzienno-granularne i WYLACZNE**: list z dnia
  granicznego NIE wchodzi w wynik (potwierdzone w grze). Wlaczny koniec
  zakresu w UI realizujemy wysylajac `przed <dzien po>` (ArkMail liczy
  kolejny dzien kalendarzowo — funkcja `nextDay`).
- `po <data>` jest takze **dzienno-granularne i WYLACZNE** — list z dnia
  granicznego NIE wchodzi w wynik (potwierdzone w grze). Wlaczny poczatek
  zakresu w UI realizujemy wysylajac `po <dzien przed>` (funkcja `prevDay`). Obie granice sa wiec symetryczne: `po` dostaje -1 dzien,
  `przed` +1 dzien.
- `dzis|wczoraj|przedwczoraj` i `dnia <data>` sa alternatywa dla pary
  `po`/`przed` — ArkMail uzywa wylacznie `po`/`przed` (deterministyczne).

### Wynik szukania

```
**Wybrane listy** odebrane:          <- naglowek przefiltrowanego listingu
 3. *R* Temat: ...                   <- N = NAJSTARSZY wynik selekcji
 2. *R* Temat: ...
 1. *R* Temat: ...                   <- 1 = NAJNOWSZY wynik selekcji
```

- Naglowek to `**Wybrane listy** <skrzynka>` (+ suffix odcinajacy, odmienia
  sie z liczba — dopasowujemy luzno, `pierwsz`).
- Numery sa **renumerowane** w kontekscie wyniku: **1 = najnowszy pasujacy
  list, N = najstarszy**; serwer wypisuje je od najstarszego do najnowszego
  (numery maleja w dol). Zweryfikowane w logach (strona 50→1 z datami
  rosnacymi; `przeczytaj list N` otwiera wpis o numerze N). Numery NIE
  odnosza sie do numerow pelnego listingu. Dlatego wyniki szukania w
  ArkMail nie maja paginacji ani wczytywania starszych; otwarcie listu
  dziala w kontekscie ostatniego (przefiltrowanego) listingu.

## List (`przeczytaj list N`)

```
List : 1
Od   : Corge
Temat: --
Do   : Gracz i Baz
Data : Wt, 24 VIII 1999, 00:11:12
<tresc, dowolne linie, w tym ramki rysowane przez gre>
[1-3 adefFhHmnqrsRux.!?-+<>] (aktualny: 1) --          <- pager prompt
```

Opcjonalny nagłówek `DW   : ...`. Nagłówek `Do   :` BYWA PUSTY (list do
siebie wysłany z samym DW — zweryfikowane w logach). List wysłany z DW
ląduje u odbiorców DW w odebranych (Od: nadawca, Do: ktoś inny, DW: my).
Treść kończy się pager promptem.

### Widok naglowkow zalezy od kopii

Widok naglowka zalezy od perspektywy kopii. Zestawienie zanonimizowanych
przebiegow nadawcy i odbiorcow daje nastepujacy model widocznosci pol:

- Nadawca: `Od`, `Do`, `DW` i `UDW`.
- Odbiorca z Do: `Od`, `Do` i `DW`, bez `UDW`.
- Odbiorca z DW: `Od`, `Do` i `DW`, bez `UDW`.
- Odbiorca z UDW: `Od`, `Do` i `DW`; widzi siebie w DW, ale nie widzi pola `UDW`.

Serwer maskuje wiec ukryta kopie w naglowku odbiorcy. Odbiorca UDW jest
przedstawiony jako DW wylacznie do siebie i nie widzi pozostalych osob z UDW.
Nie jest to uniwersalna regula programow pocztowych, lecz model zachowania
poczty Arkadii ustalony z przekazanych obserwacji.

W kopii nadawcy `Do`, `DW` i `UDW` pozostaja roznymi polami. W kopii odbiorcy
ArkMail zapisuje dokladnie pola zwrocone przez serwer: gdy serwer pokazal
czytelnika jako `DW`, plugin nie zmienia tego z powrotem na `UDW`. Z takiej
kopii nie wolno rekonstruowac pierwotnego UDW ani wnioskowac, czy istnieli
inni ukryci odbiorcy. Naglowek kopii odbiorcy nie jest globalna lista
wszystkich adresatow oryginalnego listu.

## Pager

- Prompt: `[<lo>-<hi> <dostepne-komendy>] (aktualny: <n>) -- ` (spacja na końcu).
- `d [zakres]` → `Zaznaczono do skasowania: 1.`; fizyczne kasowanie przy `q`:
  `Kasuje listy...` / `Kasuje: 1.`
- `f <imie>` → subdialog `DW: ` — konsumuje WSZYSTKIE linie aż do pustej;
  błędny adresat: `Nie ma takiego adresata (gracza, aliasu): <x>.` (lowercase!)
  i prompt `DW: ` wraca. Sukces: `List jest gotowy do wyslania.` i powrót pagera.
- Błędy: `Zly numer listu: 4.`, `Zadne listy nie zostaly wybrane.`

### Pelna pomoc pagera (`?` w trakcie czytania)

Serwer nazywa pager **"edytorem poczty"** (naglowek pomocy: "Komendy
dostepne w edytorze poczty"). Komplet komend:

```
x lub q     wyjscie z pagera
h [<kogo>]  naglowki wszystkich listow / listow od <kogo> (dopelniacz!)
H [<kogo>]  naglowki nieprzeczytanych / od <kogo>
r [<num>]   odpowiedz na aktualny list [lub <num>]
R [<num>]   odpowiedz z cytowaniem tresci
m           nowy list
f/F [<num>] <imie>   forward (F: z edycja)
d/u [<przedzial>]    zaznacz/odznacz do skasowania (przedzial np. "1,9,5-7")
-/+ [<przedzial>]    oznacz nieprzeczytany / przeczytany
a <imie>    doslij ostatnio wyslany list
e           skasuj WSZYSTKIE zaznaczone
.           pokaz aktualny list
<num>       pokaz list <num>
<           poprzedni list
> lub ENTER nastepny list (pusta linia = nastepny)
n [<num>]   zapisz tresc jako notatke
!<komenda>  wykonaj komende spoza pagera (dziala nawet w trakcie pisania)
?           ta pomoc
```

- Pagerowe `h` zwraca maksymalnie 50 pozycji i przelacza na liste odebranych,
  takze po otwarciu listu wyslanego. Nie jest metoda
  stronicowania skrzynki wyslanych ani obejscia limitu serwera.
- Prompt zawiera litere **`s`, ktorej pomoc nie dokumentuje** —
  nieudokumentowane, nie uzywac.
- Po potwierdzeniach akcji (`d`, ...) serwer WRACA do promptu pagera —
  sesja ArkMail wysyla `q` dopiero na powrocie promptu, nie na samej
  linii potwierdzenia.
- Kontekst numerow: `przeczytaj list N` i komendy pagerowe rozumieja N
  wzgledem OSTATNIEGO listingu (`listy ...`); kazdy listing (pelny,
  stronicowany, filtrowany) ma wlasna numeracje 1..N (1 = najnowszy
  z selekcji). ArkMail pokazuje graczowi wlasne numery ciagle, a przed
  operacja pagerowa re-kotwiczy wpis na swiezym listingu po dacie.

### Własne przejście do kolejnego listu (test syntetyczny)

ArkMail rozróżnia prompt o niezgodnym numerze po własnym pustym przejściu od
niejednoznacznego pagera bez takiego przejścia. W pierwszym przypadku odcina
treść dopisaną po ostatnim własnym przejściu, wysyła dokładnie jedno `q` i
zwraca wyłącznie żądany list bez uruchamiania odzyskiwania. W drugim zachowuje
odrzucenie operacji i nie wysyła automatycznego `q`; kolejna komenda czeka na
zwykły prompt.

Dowód obejmuje `MockTransport` oraz syntetyczny harness interfejsu. Potwierdza
zachowanie ArkMaila, nie nową regułę serwera ani przyczynę zaobserwowanego
wcześniej zdarzenia na realnej grze.

## Compose (`napisz list`)

Przy pipeliningu (wszystkie odpowiedzi naraz) serwer echa promptów skleja:

```
→ napisz list
→ Garply
→ Perly
Adresat: Temat: DW:              <- sklejone echo (mail)
→ <linie listu, z ramka jesli szablon>
→ **
Wpisz ~?, zeby uzyskac pomoc, lub **, by zakonczyc edycje.   (editor.mail)
 1] 2] 3] ...                    <- echo numeracji, moze byc sklejone
 14]15]16]...List zostal pomyslnie wyslany.    <- wynik moze byc sklejony z numeracja
```

Wyniki: `List zostal pomyslnie wyslany.` (urząd pocztowy) albo
`List jest gotowy do wyslania.` (poza urzędem → kolejka `niewyslane`;
fizyczna wysyłka na poczcie lub `wyslij zwierze`).

### Pelna pomoc edytora (`~?` albo `~h`)

Pomoc przekazana przez użytkownika 2026-11-29 potwierdza następującą
składnię serwerowego edytora:

```
<tekst>             Kolejna linijka tekstu.
**                  Zakonczenie edycji tekstu.
~? or ~h            Informacja o komendach edytora.
~q                  Anulowanie tekstu i przerwanie edycji.
~l (~L)             Wyswietlenie calosci tekstu z (bez) numerami linii.
~s [<num>]          Wyswietlenie ostatnich <num> linii. [Domyslnie: 10]
~a [<num>]          Pisanie na koncu tekstu albo po linii <num>.
~i [<num>]          Wstawianie na poczatku tekstu albo przed linia <num>.
~c <num> <tekst>    Zastapienie linii <num> tekstem.
~d <przedzial>      Kasowanie linii w przedziale, np. 3, 3-5, 3,5-6.
~n [<przedzial>]    Zachowanie calej tresci lub przedzialu jako notatki.
~p [<num>]          Wklejenie notatki na koncu tekstu albo po linii <num>.
~dw <imie>          Dodanie osob do listy DW podczas pisania listu.
~udw <imie>         Dodanie osob do listy UDW podczas pisania listu.
!<komenda>          Wykonanie komendy poza edytorem i powrot do edytora.
```

### Potwierdzone w konsoli `~udw`, porzucenie i zapis listu

Zanonimizowane zapisy z konsoli z 2026-11-29 i 2026-11-30 pokazuja komende
wydana bezposrednio przy numerze wiersza edytora, bez osobnego pytania o imie.
Pierwszy przebieg potwierdza jednego odbiorce i porzucenie pustego listu:

```text
 1]
→ ~udw <odbiorca-1>
Imie dodane do listy UDW.
 1]
→ ~q
Zaniechane. Brak tekstu.
>
```

W tym przebiegu:

- `~udw <odbiorca-1>` dodaje odbiorce UDW, a dokladna odpowiedz serwera to
  `Imie dodane do listy UDW.`;
- potwierdzenie nie konczy edycji i nie wysyla listu; serwer ponownie pokazuje
  ten sam numer `1]`, bez dodawania linii tresci;
- adresat, temat, DW i UDW nie sa trescia listu — po samym dodaniu UDW kolejne
  `~q` nadal zwraca `Zaniechane. Brak tekstu.`;
- `~q` zamyka edytor i wraca do zwyklego promptu `> `;
- `Imie dodane do listy UDW.` nie jest wynikiem wysylki ani sygnalem do
  wyslania `**`.

Kolejne zanonimizowane przebiegi potwierdzily, ze jedna komenda ~udw z wieloma odbiorcami
jest akceptowana. Argumenty byly rozdzielone przecinkami, z dodatkowymi
spacjami i roznica wielkosci liter. Dokladna odpowiedz dla wielu argumentow
brzmiala `Imiona dodane do listy UDW.`. Po niej serwer wracal do tego samego
numeru `1]`; wpisana nastepnie tresc tworzyla dopiero wiersz `2]`. Schemat
przebiegu:

```text
 1]
→ ~udw <odbiorca-1>,  <ODBIORCA-1>, <odbiorca-2>
Imiona dodane do listy UDW.
 1]
→ <tresc>
 2]
→ **
List jest gotowy do wyslania.
>
```

`List jest gotowy do wyslania.` potwierdza zapis listu z UDW w niewyslanych.
Nie jest dowodem fizycznego wyslania ani doreczenia przez zwierze. W szczegolach
kopii nadawcy zapisanego listu `Do   : ` moglo byc puste, a jednoliniowy
naglowek UDW zawieral
wiele osob rozdzielonych przecinkami i koncowy spojnik ` i `, zgodnie ze
schematem `UDW  : <odbiorca-1>, <odbiorca-2> i <odbiorca-3>`. Rozni odbiorcy
zachowali kolejnosc w pokazanym naglowku.

Powtorzenia w obrebie jednej komendy UDW zostaly przez serwer zredukowane do
jednego wpisu, niezaleznie od wielkosci liter. Oznacza to, ze deduplikacja w obrebie UDW
nie jest globalna: ta sama osoba mogla pozostac jednoczesnie w DW i UDW, a
powtorzenia w DW nie zostaly automatycznie usuniete. Odpowiedz w liczbie
mnogiej wystapila rowniez wtedy, gdy po deduplikacji zostal jeden unikalny
wpis, dlatego komunikat nie okresla liczby ostatecznie zapisanych odbiorcow.

Te przebiegi nie rozstrzygaja odpowiedzi na bledne imie UDW, wielu osobnych
komend `~udw` w jednym edytorze, nazw wielowyrazowych, listy rozdzielonej
wylacznie spacjami ani maksymalnej liczby odbiorcow. Pokazany naglowek UDW byl
jednoliniowy, wiec to nie jest dowodem lamanych naglowkow. Nie ma tu rowniez
dowodu rzeczywistej wysylki lub doreczenia przez zwierze. Nie zawiera tez klas GMCP,
wiec nie przypisuje nowych odpowiedzi do `mail` albo `editor.mail` na
podstawie samego wygladu konsoli. Analogicznych komunikatow dla `~dw` nie
nalezy zgadywac.

Obecny `EditorSession` rozpoznaje przy porzuceniu tylko dokladne `Zaniechane.`;
wariant z dopiskiem wymaga osobnego testu i poprawki przed uznaniem go za
obsluzony, niezaleznie od wczesniejszego dodania UDW.

ArkMail automatyzuje `napisz list`, etapy adresat/temat/DW, wysłanie treści,
`**` oraz kontrolowane `~q`, ale nie wysyla samodzielnie pozostalych komend
edytora. W szczególności `~udw` jest potwierdzoną komendą serwera, natomiast
obecny `ComposeInput` i `EditorSession` nie implementują UDW. Sama pomoc nie
opisuje odpowiedzi ani promptów podtrybów `~a`, `~i` i `~p`; przed ich
ewentualną automatyzacją potrzebne są osobne, zanonimizowane logi.

Błąd adresata na starcie: `Adresat: Nie ma takiego adresata (gracza, aliasu): thud.`
— compose przerywa się, wraca zwykły prompt `> `. W zanonimizowanych
próbach jedna nieznana osoba na początku albo w środku trzyelementowej listy
z dwiema znanymi osobami przerywała cały compose przed etapem tematu. Komunikat
wskazywał wyłącznie nieznaną osobę. Nie zapisano listu, a kolejne `napisz list`
można było wykonać od razu. Po takim błędzie nie należy wysyłać dodatkowego
`~q`, tematu, treści ani `**`.

W kolejnym przypadku lista zawierała dwie różne nieznane osoby oddzielone
przecinkami. Serwer przerwał etap adresata przed tematem i wskazał obie w
jednym komunikacie: `Nie ma takiego adresata (gracza, aliasu): <x> i <y>.`.
Spójnik `i` jest tutaj elementem odpowiedzi serwera, a nie dowodem jednej
wielowyrazowej nazwy. Plugin zachowuje cały opis jako nieprzetwarzaną treść
błędu i toastu; nie dzieli go samodzielnie.

Dwa kolejne przypadki pokazały powtórzoną nieznaną osobę na końcu i na początku
listy. W obu serwer wskazał ją dwukrotnie jako `x i x` i przerwał compose przed
tematem. Drugi przypadek zawierał również znaną nazwę wielowyrazową po błędnych
wpisach. Pełny opis `x i x` pozostaje niezmieniony: plugin nie deduplikuje go,
nie dzieli po `i` i nie zmienia kolejności.

Mieszany przypadek `A, B C,D` połączył przecinek ze spacją, znaną nazwę
wielowyrazową i przecinek bez spacji. Lista przeszła do `Temat`, a `~q` zakończyło
próbę przez `Zaniechane.`. Potwierdza to poprawność mieszanych separatorów między
niepustymi nazwami bez rozbijania znanej nazwy wielowyrazowej.

Poprawne pary rozdzielone przecinkiem bez spacji, przecinkiem ze spacją i
spacją przeszły do etapu tematu. Anulowanie przez `~q` zakończyło każdą z tych
prób odpowiedzią `Zaniechane.`. Po anulowaniu nie należy wysyłać treści ani `**`;
plugin kończy operację wynikiem `zaniechany`, bez timeoutu i ogólnego błędu.

W osobnej próbie pierwsza lista miała dwieście segmentów przecinkowych: sto
dziewięćdziesiąt dziewięć powtórzeń znanej nazwy i ostatni nieznany wpis
utworzony przez sklejenie dwóch nazw bez separatora. Serwer wskazał sklejony
wpis i zwrócił zwykły prompt. Następnie dwieście powtórzeń samej znanej nazwy
wpisano przy zwykłym prompcie, bez aktywnego compose, i serwer odpowiedział
`Slucham?`. Dopiero po nowym `napisz list` dokładnie ta sama lista wpisana na
etapie `Adresat` przeszła do `Temat`, po czym anulowano ją przez `~q`.
`Slucham?` nie jest więc odrzuceniem długiej listy adresatów ani dowodem
niedeterministyczności. Przypadek potwierdza zamknięcie compose po błędzie i
przyjęcie dwustu powtórzeń na etapie adresata. Jawne potwierdzenie użytkownika
rozstrzyga również poprawność dwustu różnych adresatów i deduplikację po stronie
Arkadii. Plugin nie replikuje deduplikacji, końcowego listingu ani dostarczenia
listu.

Temat `--` to **swiadomie wpisany, literalny temat**, nie znacznik
pustego tematu — pusty temat jest niemozliwy (serwer go nie przyjmuje;
ArkMail dodatkowo blokuje go twardo w formularzu). Przy
odpowiedzi z cytowaniem temat przenoszony doslownie:
`Odp: --`.

### Walidacja przed wysyłką

Pola adresat i DW przyjmują wyłącznie litery A-Z i a-z, przecinki i spacje.
Każde z nich może zawierać kilka nazw lub aliasów rozdzielonych przecinkami
albo spacjami. Dwa zanonimizowane przypadki dla tej samej pary różnych
adresatów, podanej w tej samej kolejności, potwierdziły ten sam wynik dla obu
separatorów. Lista niewysłanych przedstawiła ten sam zestaw w kolejności
`druga osoba, nadawca`, a szczegóły listu miały identyczny podział:
druga osoba w `Do`, nadawca w `DW`. Kolejność wyświetlona przez serwer
różniła się od kolejności wpisu, ale nie jest podstawą do zmiany kolejności
przez plugin.

Niezależnie od tych logów użytkownik wprost potwierdził, że czterech
poprawnych adresatów można zapisać jako `A B C D`, `A, B, C, D` albo
`A,B,C,D` i każda z tych form jest poprawna. Potwierdził również akceptację
więcej niż czterech różnych oraz dwustu różnych poprawnych adresatów, wykrywanie
nieznanych osób niezależnie od pozycji i powtórzeń, poprawność mieszanych
separatorów oraz deduplikację wykonywaną przez Arkadię. Nie ma podstaw do
wprowadzania lokalnego limitu liczby adresatów ani replikowania deduplikacji.

Osobny przypadek potwierdził przejście do tematu dla pary złożonej z nazwy
jednowyrazowej i znanej nazwy dwuwyrazowej. W późniejszej liście mieszanej
znana nazwa dwuwyrazowa również nie została zgłoszona jako błędna, mimo
występowania między wpisami rozdzielonymi spacjami i przecinkami. Log nie
rozstrzyga, czy jest to nazwa gracza czy alias, ani nie dowodzi akceptacji
dowolnej nieznanej nazwy wielowyrazowej. Dowodzi natomiast, że spacja nie
zawsze jest granicą adresata i lokalne advisory nie może dzielić mechanicznie
każdej spacji bez uwzględnienia znanych nazw i aliasów.

W przypadku powtórzenia nadawcy wpisano go dwukrotnie ze spacją. Lista
niewysłanych pokazała jednego adresata, a w szczegółach listu pole `Do`
było puste, a `DW` zawierało nadawcę. Deduplikację serwera potwierdził
użytkownik; ta pojedyncza obserwacja nie uogólnia natomiast reguł przenoszenia
nadawcy do `DW`, których plugin i tak nie replikuje.

Jedynym dozwolonym przekształceniem listy jest rozwinięcie grupy należącej
do pluginu do jej członków w kanonicznym formacie `A, B, C, D`. Alias
pozostaje nazwą serwerową. Ręcznie wpisanej wartości plugin nie przepisuje
automatycznie przed wysłaniem: surowa wartość niepustych pól trafia do
edytora bez przycinania zewnętrznych spacji przez `trim()`, normalizacji
separatorów, deduplikacji, zmiany kolejności, zamiany spacji na przecinki,
przepisania szkicu ani zmiany podziału między `Do` i `DW` na podstawie
własnych założeń. Pusty albo złożony wyłącznie ze spacji `DW` pozostaje
nieobecny na podstawie walidacji pola opcjonalnego; nie jest listą adresatów.
Jeżeli Arkadia przekształca wpis samodzielnie,
plugin nie wykonuje tych przekształceń za nią i ich nie naśladuje.
Ostrzeżenia mogą być deduplikowane lokalnie bez deduplikowania danych
wysyłanych do serwera. Lokalna baza osób nie jest kompletnym źródłem prawdy
o graczach i aliasach, dlatego advisory guard wyłącznie ostrzega i nie blokuje
wysyłki; ostateczna walidacja należy do serwera. Spójnik ` i ` z sekcji o
listingach dotyczy wyłącznie parsowania odpowiedzi serwera, nigdy wysyłki;
wolne słowo `i` jest odrzucane przy walidacji.

Logi i jawne potwierdzenia użytkownika zamykają kwestie liczby różnych
adresatów, pozycji i powtórzeń nieznanych osób, mieszanych separatorów oraz
deduplikacji. Więcej niż czterech różnych i dwieście różnych poprawnych adresatów
są akceptowani. Powtórzona nieznana osoba jest wykrywana na początku i na końcu,
a opis `x i x` zachowuje oba wystąpienia. Mieszane separatory między niepustymi
nazwami są poprawne. Deduplikację wykonuje Arkadia, nie plugin. Końcowy listing,
kolejność i podział pól nie są podstawą do przepisywania danych przez plugin.
Przypisanie dwuwyrazowego wpisu do gracza albo aliasu nie wpływa na jego działanie.
Testy lokalne sprawdzają obsługę nazwanych przypadków przez plugin, ale ogólne reguły
serwera pochodzą z logów i jawnych potwierdzeń użytkownika, nie z mocków.

Adresat jest wymagany, a DW może pozostać puste.

Temat i treść nie mogą zawierać znaków `;` ani `#`. Oba pola są wymagane.
Sam szablon lub ramka bez wpisanej treści jest pustym listem i nie może zostać
wysłany. Błędny tekst nie jest poprawiany automatycznie. Te same reguły
obowiązują w formularzu i bezpośrednio w handlerze wysyłki.

### Widocznosc w oknie gry (plugin)

- **Gag = blokada sesji.** Linie pocztowe (klasa `mail`) sa tlumione w
  glownym oknie tylko podczas operacji pluginowej trzymajacej blokade
  (listingi, tresci listow, kasowanie) — to spam, ktory smieci okno
  Parser dostaje linie ZAWSZE, gag tłumi wylacznie
  wyswietlanie.
- **Compose jest odgagowany**: dialog `Adresat: Temat: DW:`,
  numeracja edytora i wynik (`List zostal pomyslnie wyslany.` / bledy)
  sa widoczne, a wysylki composera ida z echem (`→ napisz list`, ...) —
  gracz widzi dokladnie to, co przy recznym pisaniu listu.
- **Lot zwierzecia pocztowego nigdy nie jest gagowany** — `wyslij
  zwierze` nie bierze blokady sesji, wiec `Wysylasz <zwierze> na poczte.`,
  powrot (`Wsrod trzepotu skrzydel ...`) i dostawa niewyslanych sa
  zawsze widoczne. Komenda z przycisku pluginu rowniez ma echo.

## Aliasy pocztowe

```
Posiadasz nastepujace zdefiniowane aliasy pocztowe:
	foo: Bar
```

Wpis: tab, nazwa, dwukropek, rozwiniecie (możliwe wiele celów — parsowane
po przecinku). ArkMail aliasów NIE tworzy — tylko odczyt i użycie.

## Powiadomienia

```
Masz nowa poczte od Foo.         (notification.mail; imię w dopełniaczu)
Wysylasz <zwierze> na poczte.      (other; np. "Wysylasz sowa...")
```

`<zwierze>` zależy od gracza — komenda `wyslij zwierze` wysyła zwierzę
właściciela (kruk, sowa, gołąb itp.), a serwer odmienia jego nazwę.

GMCP: moduł `Mail 1`, pakiet `mail.state` = `{unread, unreceived, unsent}`
(auto-push po zmianie). Klient Dargoth ma chip w stopce na tym stanie.

## Przedstawieni / zapamietani (baza kontaktów)

```
[28] Osoby, ktore zostaly ci ostatnio przedstawione, to Foo, Quux, ..., Zonk i Waldo.
```

Licznik w nawiasie kwadratowym, imiona po przecinku, ostatni separator ` i `.

## Limit 50 i archiwum

Serwer pokazuje max 50 najnowszych (`prezentowane jest pierwsze 50`).
Starsze: `listy <skrzynka> przed <d> <miesiac rzymski> <yyyy>`
(zweryfikowane w logach: `listy wyslane przed 9 ix 1999`) — ArkMail
paginuje wstecz i buduje lokalne archiwum poza limitem.
Granice `przed` i `po` sa wylaczne i dzienne, wiec wiecej niz 50 listow z jednego dnia
tworzy niedostepna czesc listingu. Nie ma potwierdzonej
komendy, ktora ja zwraca. ArkMail zapisuje taki dzien jako trwala luka,
pokazuje ja w Kontaktach i nie oznacza skrzynki jako kompletnej.
Trwalosc: IndexedDB per postac (`arkmail.<postac>.<klucz>`). Dane sa
odczytywane przed utworzeniem UI, a zmiany zapisuje kolejka transakcji.
Przy niedostepnej IndexedDB wtyczka uzywa RAM i zglasza brak trwalego
zapisu. Dawne klucze localStorage sa usuwane bez migracji danych.

## Konczenie operacji i spojnosc archiwum

- Kompletny odczyt pagera konczy sie na zwyklym promptcie albo po krotkiej
  ciszy od wyslania `q`. Bez promptu list jest zwracany, otwierany i zapisywany,
  a kolejna operacja moze rozpoczac sie od razu, bez odzyskiwania kanalu.
  Usuwanie, przekazywanie i import nadal wymagaja potwierdzonego zakonczenia.
  Zakonczenie operacji zdejmuje hook modalny, wiec pozniejsze reczne `q`/`x`
  nalezy do gracza i nie jest przez ArkMail tlumione.
- Listing konczy sie na zwyklym promptcie albo echcie kolejnej komendy,
  takze gdy prompt jest opozniony, ale dociera przed limitem ciszy.
  Domyslnie po 600 ms ciszy zebrany listing wraca i zwalnia sesje bez
  odzyskiwania. Pozniejszy prompt nie zmienia juz zwroconego wyniku.
- Listing zwrocony po ciszy jest traktowany tak samo jak zakonczony
  promptem: mozna go pokazac, zapisac i zatwierdzic. Ucieta strona otwiera
  kolejna kotwice, a kompletny skan moze zastapic archiwum, usunac
  znikniete rekordy, wyczyscic luki i ustawic stempel indeksacji.
  Indeksacja nie pomija skrzynki z powodu samego braku promptu.
  Rzeczywiste bledy strukturalne, powtorzenia bez postepu i luki nadal
  zatrzymuja pelne zatwierdzenie.
- Brak poprawnej odpowiedzi do pelnego limitu nadal odrzuca operacje
  i uruchamia ograniczone odzyskiwanie kanalu.
- Lokalny identyfikator sesji lub generacji porzadkuje jedynie zdarzenia
  wtyczki; nie dowodzi pochodzenia odpowiedzi serwera. Do potwierdzenia
  kanalu nie wolno prowadzic rownoleglych odczytow tego samego zasobu.
  Niejednoznaczna, spozniona albo niezgodna odpowiedz nie zmienia archiwum
  i nie jest automatycznie ponawiana.
- Kazda poprawna skrzynka jest zatwierdzana niezaleznie. Jeden punkt
  zatwierdzenia obejmuje listy, metadane, kontakty, UI i trwaly zapis.
  Blad kolejnej skrzynki nie cofa wczesniejszego sukcesu, a stan blednej
  skrzynki pozostaje niezmieniony. Magazyn awaryjny RAM nie jest traktowany
  jako potwierdzenie trwalego zapisu.
- Pelna pusta odpowiedz musi wskazywac jednoznaczna skrzynke. Odpowiedz
  niejednoznaczna nie moze wyczyscic archiwum; pusty wynik jednoznacznego
  filtra jest poprawnym wynikiem.
- Nieznanego pagera nie wolno zamykac automatycznym `q`. Reczna operacja
  pokazuje wyjasnienie, a kolejna komenda czeka na zwykly prompt. Reconnect
  i `dispose()` wykonuja cichy lokalny cleanup bez `q` ani `~q`.
- Przechwycona komenda gracza `q`/`x` ustawia oczekiwanie na zwykly prompt
  takze bez echa. Echo jest sygnalem dodatkowym, a pozne lub powtorzone echo
  po zwyklym prompcie nie przywraca trybu poczty gracza.
- `DargothTransport` ma staly, nietlumacy hook wejscia o priorytecie 101.
  Poza modalem przekazuje rzeczywista komende gracza subskrybentom jako
  `cls: command` takze bez pozniejszej linii echa. Pomija wlasne synchroniczne
  wysylki i aktywny modal, ktorym zarzadza osobny hook. `dispose()` usuwa oba
  hooki, wiec ponowne zaladowanie nie zostawia zduplikowanego obserwatora.
- Kazda wlasna wysylka, takze z `echo=false`, ma przez najwyzej 10 sekund
  dopasowanie do ewentualnej linii echa. Dopasowanie FIFO oznacza ja `own`,
  dzieki czemu echo wlasnego odczytu nie jest traktowane jako poczta gracza.
  Pamiec obejmuje najwyzej 10 wpisow. Timer wygasza wysylki z jawnym echem;
  pozostale uzywaja terminu sprawdzanego przy kolejnej linii strumienia, bez
  dodatkowych timerow w pauzach pobierania i paginacji.
- Odzyskiwanie ma ograniczony czas, a zwykly prompt konczy je jednokrotnie.
  Nie wolno pozostawiac bezterminowej blokady ani zdejmowac jej automatycznie
  bez synchronizacji kanalu.
- `Wyczysc zapisane dane` jest operacja wylacznie lokalna i nie korzysta
  z blokady sesji. Dziala takze podczas odzyskiwania i aktywnej operacji:
  uniewaznia biezace wyniki, zachowuje dotychczasowy stan polaczenia
  i nie wysyla komend do gry. Czyszczenie magazynu nastepuje po wczesniejszych
  zapisach, a pozna odpowiedz anulowanej sesji nie moze odtworzyc danych.
- Blad lokalnej bazy IndexedDB jest zglaszany jako blad zapisu, nie awaria
  serwera. Nie zwieksza ani nie resetuje serii bledow komunikacji, a rekord
  pozostaje dostepny do ponowienia zapisu.

## Reguły dla portów (WWW / Mudlet)

- Klasy gmcp_msgs na oficjalnym kliencie WWW są jedynym źródłem tekstu —
  tam klasyfikacja jest ŁATWIEJSZA (linie przychodzą już otagowane).
- Regexy są PCRE-zgodne (Mudlet) — bez lookbehind, bez flag specyficznych
  dla JS poza case-insensitive tam, gdzie zaznaczono.
- Golden fixtures (`tests/fixtures/*.json`) są formatowo neutralne:
  `{cls, text}` — te same pliki zasilają testy TS i testy Lua.
