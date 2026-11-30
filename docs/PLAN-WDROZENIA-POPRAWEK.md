# Plan wdrozenia poprawek ArkMail

Status: dokument roboczy, przygotowany 2026-11-29 dla wersji 1.30.26,
uzupelniony i zweryfikowany wzgledem kodu 2026-11-30. Audyt objal glowna
galaz w stanie `914ba9dae71e3d3f6678ba98a430bb934247b05a`, w szczegolnosci
filtry, edytor, pager, archiwum, odpowiedzi, eksport, aliasy, testy, paczki
i wydanie.
Ma zachowac wyniki analizy niezaleznie od historii czatu. Usunac ten dokument
i jego test kontrolny po wykonaniu oraz zweryfikowaniu wszystkich opisanych
poprawek, w commicie przygotowujacym ostateczne wydanie i przed jego tagiem.

## Zasady wykonania

- Nie implementowac kolejnych punktow bez polecenia uzytkownika.
- Kazda zmiana zachowania zaczyna sie od lokalnego, czerwonego testu na
  starym kodzie. Test i poprawka trafiaja do jednego commita.
- Zakres testow ma odpowiadac zmianie. Przy zmianie wylacznie dokumentacji
  uruchamiac tylko testy bezposrednio zwiazane z ta trescia oraz kontrole
  higieny repozytorium, a nie pelny zestaw projektu.
- Przy zmianach kodu produkcyjnego nadal obowiazuje pelny zestaw przed
  scaleniem zgodnie z docs/ZASADY.md. Pelnych macierzy E2E nie uruchamiac
  lokalnie.
- Nie umieszczac w repozytorium nazw postaci, tresci prywatnych listow,
  tokenow ani innych danych wrazliwych.
- Publikacja w katalogu pluginow i inne dzialania w uslugach zewnetrznych
  wymagaja osobnego polecenia. GitHub Release nalezy do prac nad wydaniem.
- Testy maja uzywac syntetycznych danych, kontrolowanego transportu, zegara i
  magazynu. Ponowienie operacji, pusty wynik oraz no-op nie moga duplikowac
  komend, rekordow, zdarzen UI ani zapisow. Wyniki nie moga zalezec od
  kolejnosci watchera, czasu sciennego ani wczesniejszego testu.
- Nie dodawac nowych zdarzen ani pol diagnostycznych w krokach 1-4 i 6. Nie
  tworzyc instrumentacji, ktora krok 5 musialby pozniej usuwac.
- Nie wykonywac komend do gry ani prob live w ramach tych prac. Zdalne E2E
  uruchamiac tylko w istniejacym, bezpiecznym srodowisku CI zgodnie z ZASADY.

## 1. Filtry

### Diagnoza

Reczny przycisk czyszczenia dziala, poniewaz czysci wspolny `searchDraft`
i wywoluje `onClearSearch()`. Zmiana skrzynki wykonuje obecnie tylko
`store.setActiveBox(box)` oraz `handlers.onRefreshBox(box)`. Nie konczy
wyszukiwania i nie czysci pol.

Jeden `searchDraft` w `src/arkmail/ui/render.ts` jest wspoldzielony przez
wszystkie skrzynki. Dlatego po zmianie skrzynki formularz moze pokazywac
stare wartosci. Banner zalezy natomiast od zgodnosci `state.search.box` ze
`state.activeBox`, wiec banner i przycisk czyszczenia starego wyszukiwania
moga zniknac mimo pozostawienia jego pol.

Problem obejmuje rowniez lokalne stany podwidokow: `deletionDraft`,
`archFilter`, `contactView.filter`, `contactView.sort`, `bookFilter` oraz
`groupFilter`. Trzeba rozroznic swiadoma zmiane skrzynki, zakladki lub
podwidoku od zwyklego ponownego renderowania.

Usuwanie ma dodatkowy defekt. `setDeletionBox()` resetuje wynik, zaznaczenie,
komunikat i uzbrojenie, ale zachowuje `filters`. Nastepnie `fireSearch()`
ponownie uzywa starego `deletionDraft`. Stary filtr moze wiec nie tylko
pozostac widoczny, lecz takze zostac automatycznie zastosowany do nowej
skrzynki.

Wyszukiwanie listow nie ma tez ochrony UI przed pozna odpowiedzia, ktora
istnieje juz dla Usuwania przez `deletion.revision`. Odpowiedz rozpoczeta
przed zmiana kontekstu nie moze odtworzyc starego widoku. Nadal trzeba
poprawnie zaksiegowac kontekst listingu i ewentualne dane archiwum.

### Wymagane zachowanie po poprawce

- Zmiana skrzynki czysci pola, konczy stary tryb wyszukiwania i przywraca
  pelny, niefiltrowany widok nowej skrzynki. Dla zaakceptowanej zmiany
  wykonywane jest dokladnie jedno pelne odswiezenie bez starego zapytania.
- Kontrole blokady wykonac przed zmiana `activeBox`. Odrzucona zmiana nie
  moze przelaczyc skrzynki, wystartowac odswiezenia ani zostac wykonana
  pozniej bez ukrytego kolejkowania. Nie wolno przy niej wywolywac ogolnego
  `cancelConnectionOperations()` ani przerywac niezwiazanych transakcji.
  Dotychczasowy komunikat zajetosci pozostaje jedynym skutkiem dla UI.
- Reset wykonuja jawne operacje przejscia, nigdy sam render. Macierz resetow:
  - wyjscie z List czysci `searchDraft`, konczy `state.search`, usuwa wlasciwe
    wpisy `stashedViews` i przywraca pelne widoki;
  - wyjscie z Usuwania czysci `deletionDraft`, filtry, wynik, zaznaczenie,
    komunikat, uzbrojenie i uniewaznia poprzednia rewizje;
  - wyjscie z Archiwum czysci wszystkie pola `archFilter`, lacznie ze
    `skrzynka`, datami, `archView.sub` oraz `contactView.filter`,
    `contactView.sort` i `contactView.sub`;
  - wyjscie z Kontaktow czysci `bookFilter` i `groupFilter`;
  - zmiana podwidoku czysci filtry opuszczanego kontekstu, a powrot pokazuje
    stan poczatkowy.
- Programowy `jumpTo()` z osoby do Archiwum najpierw czysci poprzednie filtry,
  potem ustawia `archFilter.osoba` i `archFilter.skrzynka`. Pozniejsze
  `store.setTab('archiwum')` nie moze usunac celowo ustawionego filtra.
- `composeDraft` nie jest filtrem. Zmiana zakladki, skrzynki lub podwidoku nie
  kasuje szkicu listu. Otwarcie listu w wynikach rowniez nie jest zmiana
  kontekstu filtrow i zachowuje dotychczasowy kontrakt bez nowego odswiezenia.
- Zwykly rerender w tym samym kontekscie zachowuje wszystkie wpisywane drafty.
- Usuwanie startuje w nowej skrzynce z pustym zapytaniem i nie ponawia
  poprzedniego filtra.

### Pozne odpowiedzi wyszukiwania

Kazde wyszukiwanie ma przechwycic numer rewizji kontekstu oraz numer generacji
polaczenia i magazynu. Nowa swiadoma zmiana kontekstu zwieksza rewizje; zwykly render jej
nie zmienia. Odpowiedz rozpatrywac w nastepujacej kolejnosci:

1. Odpowiedz ze zmienionej generacji polaczenia i magazynu jest calkowicie
   porzucana: bez archiwum, `listingCtx`, wpisow `ctx`, UI, notyfikacji i
   czyszczenia zajetosci nowej operacji.
2. Pomyslna odpowiedz listy z tej samej generacji zachowuje trwale skutki
   wykonanego odczytu. Dla wynikow nalezy idempotentnie scalic archiwum,
   otrzymac `archiveId`, wykonac `stampEntries()` i zaktualizowac globalny
   kontekst ostatniego listingu przez `bumpCtx()`. Dla pustej listy wykonac
   `bumpCtx(box, search)`. Tego ksiegowania nie wolno pominac tylko dlatego,
   ze rewizja UI jest juz nieaktualna; `resolveEntry()` zalezy od zgodnosci
   znacznika listingu.
3. Dopiero po ksiegowaniu sprawdzic rewizje UI. Tylko aktualna rewizja moze
   wykonac `ui.setSearch()`, `ui.applySearchResults()`, notyfikacje i inne
   mutacje widoku. Nieaktualna nie moze zmienic `activeBox`, `search`, `boxes`,
   `stashedViews`, szkicow, zaznaczenia ani komunikatow nowego kontekstu.
4. Pozny blad nie moze pokazac starego toastu, zakonczyc nowego wyszukiwania
   ani wyczyscic cudzej zajetosci. Sprzatanie `busy` i blokady musi byc
   warunkowane tozsamoscia operacji, nie samym faktem zakonczenia `Promise`.

Scalenie archiwum po identycznym wyniku ma byc no-op, a ponowiona odpowiedz
nie moze dodac duplikatow ani zmienic stabilnych identyfikatorow. Zmiana
kontekstu nie moze powodowac ukrytej kolejki komend.

### Testy do napisania przed implementacja

- Zmiana skrzynki z aktywnym wyszukiwaniem oraz z samym niewyslanym draftem;
  osobno zmiana zaakceptowana i odrzucona przez blokade.
- Pelna macierz wyjsc i powrotow dla List, Usuwania, Archiwum i Kontaktow,
  lacznie ze wszystkimi wymienionymi polami oraz podwidokami.
- Wyczyszczenie `state.search` i odpowiedniego schowka `stashedViews`.
- Jedno pelne odswiezenie zaakceptowanej nowej skrzynki i zero odswiezen oraz
  zero zmian `activeBox` przy odrzuceniu; brak komendy ze starym filtrem.
- Reset Usuwania oraz jedno wyszukiwanie z pustym zapytaniem.
- Programowy `jumpTo()` zachowuje filtr osoby i skrzynki, natomiast zwykly
  rerender oraz otwarcie listu nie resetuja zadnego draftu.
- Pozna lista: archiwum i kontekst numeracji zostaja poprawnie zaksiegowane,
  ale nowy UI pozostaje bajtowo bez zmian. Pozny pusty wynik rowniez konczy
  stary kontekst wyszukiwania bez odtwarzania starego widoku.
- Pozna odpowiedz po zmianie generacji nie zapisuje niczego. Pozny blad nie
  pokazuje komunikatu i nie zdejmuje zajetosci nowej operacji.
- Powtorzenie tej samej odpowiedzi jest idempotentne dla archiwum i wpisow.
- `composeDraft` przetrwa zmiane zakladki i skrzynki.

## 2. Diagnostyka

### Diagnoza i zakres usuniecia

Do usuniecia sa trzy niezalezne mechanizmy, nie tylko przycisk `Diag`:

1. Glowny `DiagnosticsLog`: rejestr zdarzen, kontrolka UI, snapshoty,
   renderowanie tekstu i instrumentacja handlerow.
2. Rejestr pobierania archiwum: `ArchiveDownloadDiagnostic`,
   `makeArchiveDownloadDiagnostic()`, `recordArchiveDownloadDiagnostic()`,
   `readArchiveDownloadDiagnostics()` i `clearArchiveDownloadDiagnostics()`.
3. Rejestr pauz i anulowan: `WaitDiagnostic`, `readWaitDiagnostics()`,
   `clearWaitDiagnostics()` oraz zapis zdarzen w `recordWait()` i
   `waitOrCancel()`.

Calkowicie przeznaczone do usuniecia sa moduly:

- `src/arkmail/core/diagnostics.ts`;
- `src/arkmail/ui/diagnostics.ts`;
- `src/arkmail/ui/handlerDiagnostics.ts`.

Instrumentacje trzeba usunac takze z:

- `src/arkmail/adapters/dargothTransport.ts`;
- `src/arkmail/core/archiveDownload.ts`;
- `src/arkmail/core/session/editor.ts`;
- `src/arkmail/core/session/importer.ts`;
- `src/arkmail/core/session/mailbox.ts`;
- `src/arkmail/core/session/pager.ts`;
- `src/arkmail/core/timing.ts`;
- `src/arkmail/index.ts`;
- `src/arkmail/ui/render.ts`.

Diagnostyka znajduje sie rowniez w historycznym stabilnym ZIP 1.30.26, ktorego
nie wolno nadpisac. Test usuniecia ma sprawdzac `src`, swiezy
`build/arkmail/index.ts` oraz paczke robocza zbudowana z biezacego zrodla do
katalogu tymczasowym. Nie moze wymagac zmiany starych ZIP ani twierdzic, ze
historyczne artefakty nie zawieraja diagnostyki. Nowy stabilny ZIP powstaje
dopiero po podbiciu wersji w kroku wydania.

Nie wykryto dodatkowych kanalow `console.*`, globalnych obiektow debugujacych,
telemetrii ani wysylania rejestrow do sieci. Rejestry dzialaja w RAM, ale mimo
to maja zostac usuniete. Nie cofac przy tym funkcjonalnych poprawek z
1.30.25-debug.2, blokady publikacji wylacznie z `main`, kontroli wersji w
`tests/smoke-load.test.mjs` ani braku publicznych getterow debug transportera.

### Elementy funkcjonalne, ktorych nie wolno usunac

- `ArchiveDownloadOutcome` i `FetchBodyResult`;
- kategorie wynikow sterujace podsumowaniami i pobieraniem;
- anulowanie, flagi anulowania i sprzatanie timerow;
- `DownloadEta` oraz pomiary czasu potrzebne do ETA;
- wlasciwe komunikaty bledow i zachowanie transportu, echa oraz gagowania.

### Zaleznosci testowe

Bezposrednie zaleznosci wystepuja w:

- `tests/diagnostics.test.ts`;
- `tests/downloadBreaker.test.ts`;
- `tests/downloadDenseDay.test.ts`;
- `tests/downloadDurableWrite.test.ts`;
- `tests/downloadOutcomes.test.ts`;
- `tests/downloadProgress.test.ts`;
- `tests/sessionIdentity.test.ts`;
- `tests/timing.test.ts`.

Przed usunieciem rejestrow trzeba oddzielic testy zachowania od odczytu
diagnostyki. Nalezy zachowac dowody liczby i kolejnosci komend, zatrzymania
po anulowaniu lub reconnectcie, trwalego zapisu, podsumowan, czyszczenia
timerow oraz braku zapisu obcej tresci. `diagnostics.test.ts` moze zniknac
z mechanizmem, ale nie wolno utracic pokrycia funkcjonalnego.

Po usunieciu dodac statyczny test braku kontrolki, rejestrow i instrumentacji
w `src`, `build/arkmail/index.ts` oraz dwoch plikach swiezej paczki roboczej.
Najpierw ma on przejsc lokalnie jako czerwony na obecnym kodzie. Paczke robocza
wolno zlozyc przez funkcje `build()` generatora z wynikiem w katalogu
tymczasowym; nie wolno wywolywac sciezki zapisujacej do `releases/`.

W tym samym kroku usunac resztki obslugi paczek prerelease/debug:

- `scripts/build.js`: usunac specjalny filtr `_debug_N.zip`, ale nie zmieniac
  generycznego parsera wersji innych pluginow na sztywno trzysegmentowy;
- `scripts/make_release_zip.py`: dopuszczac wylacznie stabilne `X.Y.Z`;
- `scripts/release.mjs`: nazwa wyniku ma juz zakladac wylacznie stabilna
  wersje i zastepowac tylko kropki;
- `tests/releaseLayout.test.mjs`: usunac fixture debug i pozostawic przypadki
  stabilne; dodac negatywny test odrzucenia prerelease przez generator.

Historycznych ZIP nie nadpisywac pod tym samym numerem wersji. Historycznych
tagow i GitHub Releases debug nie usuwac bez osobnej decyzji. Przy nowym
stabilnym wydaniu nadal obowiazuje higiena `releases/`: w repozytorium zostaje
wylacznie paczka biezacej wersji, a poprzedni ZIP jest usuwany w commicie
nowej wersji, nie nadpisywany. Testy wersji maja nadal sprawdzac zgodnosc numeru w meta,
manifestcie, nazwie ZIP i `PluginInfo`.

## 3. Edytor i protokol

Pelna pomoc `~?` / `~h` zostala zapisana w `docs/PROTOCOL.md`. Obejmuje
`**`, `~q`, `~l`, `~L`, `~s`, `~a`, `~i`, `~c`, `~d`, `~n`, `~p`, `~dw`,
`~udw` oraz `!<komenda>`. Dokument zaznacza, ze ArkMail nie automatyzuje
obecnie wszystkich tych komend.

### 3.1 Porzucenie pustego edytora

Przekazany protokol potwierdza rowniez pusta odpowiedz:

```text
Zaniechane. Brak tekstu.
```

`src/arkmail/core/session/editor.ts` rozpoznaje obecnie wylacznie dokladne
`Zaniechane.`. Nowy wariant nie konczy od razu operacji jako `zaniechany`.
Przy pozniejszym timeoutcie istnieje ryzyko wejscia w sciezke kontrolowanego
`~q`, mimo ze edytor mogl juz zostac zamkniety.

Przed poprawka trzeba dodac lokalne testy, ktore na starym kodzie wykaza:

- brak natychmiastowego wyniku `zaniechany` dla `Zaniechane. Brak tekstu.`;
- ten sam wynik po wczesniejszym `Imie dodane do listy UDW.` i powtorzonym
  numerze wiersza, bez traktowania potwierdzenia UDW jako wysylki lub tresci;
- ryzyko timeoutu i ogolnego bledu zamiast poprawnego zamkniecia;
- brak gwarancji, ze nie zostanie wyslane dodatkowe `~q`;
- brak zamkniecia nowego wariantu rowniez po wczesniejszym wlasnym timeoutcie;
- brak zdjecia zajetosci i zamkniecia modala przez handler UI.

Po poprawce wszystkie te przypadki maja konczyc sie spokojnym porzuceniem,
bez dodatkowej komendy i bez bledu dla uzytkownika.

### 3.2 Lamane naglowki listu

#### Diagnoza i porownanie

Problem dotyczy naglowkow odczytywanego listu, a nie zawijania tresci w
`letterRender` ani zawijanego wiersza listingu. Serwer moze przeniesc dalsza
czesc `Temat`, `Do`, `DW` albo `UDW` do kolejnej linii zaczynajacej sie
co najmniej dwoma bialymi znakami.

Delwing ma w `src/client/scripts/poczta.ts` stan `lastHeaderField` oraz
`letterContinuationPattern = /^\s{2,}(.+)$/`. Kontynuacje `Od`, `Temat`,
`Do` i `DW` przycina i dokleja z jedna spacja. Test E2E potwierdza lamane
`Do` wraz z pozniejszym uzyciem pelnej listy odbiorcow w odpowiedzi
wszystkim. Dla lamanego `Temat` i `DW` obsluga wynika z kodu, ale w
sprawdzonych testach nie ma osobnych przypadkow. Delwing nie ma wzorca
odczytu `UDW`; taka linia moze zostac pominieta, a jej kontynuacja moze
zostac blednie doklejona do wczesniejszego `Do` albo `DW`. Tego zachowania
nie wolno przenosic do ArkMaila.

ArkMail rozpoznaje jednoliniowe `DW` i `UDW` wspolnym wzorcem w
`parseLetterHeaderLine()` i blednie zapisuje oba jako `dw`, a nastepnie `cc`.
Ten sam kontrakt powtarzaja `LetterContent`, `ArchiveHeaders`, szczegoly UI,
eksport i odpowiedzi. Istniejace testy utrwalaja wiec niepoprawne scalenie,
zamiast chronic wlasciwe rozroznienie. Dodatkowo `PagerSession` w
`src/arkmail/core/session/pager.ts` nie przechowuje ostatniego naglowka.
Przed `Data` kazda niepasujaca linia jest pomijana, wiec kontynuacja nie
trafia ani do naglowka, ani do tresci. Odczyt moze zakonczyc sie bez bledu
z niepelnymi danymi, ktore nastepnie zasila archiwum, odpowiedzi i eksport.
Sprawdzone testy nie zawieraja wcietych kontynuacji naglowkow.

`docs/PROTOCOL.md` opisuje rowniez widok naglowka zalezny od kopii. Widok
nadawcy zawiera `Od`, `Do`, `DW` i `UDW`. Widok odbiorcy z `Do` albo `DW`
zawiera `Od`, `Do` i `DW`, bez `UDW`. Odbiorca UDW widzi `Od`, `Do` i `DW`;
serwer pokazuje go w DW obok zwyklych odbiorcow DW, ale nie pokazuje pola
`UDW`. Oznacza to, ze rozdzielenie pol jest wymagane tam, gdzie serwer je
przekazal. Z kopii odbiorcy nie wolno rekonstruowac pierwotnego UDW.

#### Docelowy zakres poprawki

- `LetterHeaderField` ma rozrozniac `dw` i `udw`. Osobne wzorce parsera maja
  odwzorowywac `DW -> dw/cc` oraz `UDW -> udw/bcc`. UDW nie moze zasilic pola dw/cc.
- `LetterContent` otrzymuje `bcc: string | null`. `PagerSession` zapisuje `DW`
  w `cc`, a `UDW` w `bcc`; pusty `Do` i brak `UDW` pozostaja prawidlowymi
  danymi. Nie zmieniac stabilnych identyfikatorow archiwum ani pola `party`
  pochodzacego z listingu.
- `PagerSession` ma sledzic ostatni rozpoznany naglowek wyspecjalizowanym
  stanem, analogicznym funkcjonalnie do `lastHeaderField`, bez kopiowania
  luki Delwinga przy UDW.
- Kontynuacje rozpoznawac tylko przed zakonczeniem naglowkow przez `Data`
  i tylko dla `od`, `temat`, `do`, `dw` oraz `udw`. Kontynuacja UDW trafia
  wylacznie do `bcc`; nigdy do `to` ani `cc`. Kontynuacja DW trafia wylacznie
  do `cc`.
- Kontynuacja jest dopuszczalna bezposrednio po obslugiwanym naglowku albo
  po jego wczesniejszej kontynuacji. Inna niepasujaca linia konczy ten
  kontekst zamiast przypisywac pozniejsze dane do ostatniego znanego pola.
  W szczegolnosci linia zlozona wylacznie z bialych znakow nie jest
  kontynuacja, nie dokleja pustego fragmentu i przerywa kontekst.
- Kazdy fragment kontynuacji przycinac zewnetrznie i dolaczac jedna spacja.
  Nie zostawiac spacji poczatkowej przy pustym `Do`, nie zmieniac przecinkow,
  spojnikow, kolejnosci, powtorzen ani wielkosci liter i nie deduplikowac
  odbiorcow.
- `Data` nadal konczy naglowki. Wciete linie tresci po dacie maja trafiac do
  `body` bez zmian; nie wolno sklejac daty ani filtrowac wcietej tresci.
- Ten widok nadawcy zachowuje trzy osobne listy: `to`, `cc` i `bcc`. Ten
  widok odbiorcy zapisuje dokladnie to, co zwrocil serwer. Gdy odbiorca UDW
  widzi siebie jako `DW`, ArkMail pozostawia go w `cc`, ustawia `bcc` jako
  brak naglowka i nie probuje odzyskac pierwotnej klasyfikacji.
- `ArchiveHeaders` otrzymuje `bcc?: string | null`. Przy nowym pelnym odczycie
  `null` oznacza potwierdzony brak naglowka UDW w tej kopii, a napis jego
  obecnosc. Brak wlasciwosci w starym rekordzie oznacza dane nieznane, nie
  brak UDW. Magazyn, `validArchiveHeaders()` i `upsertLetters()` maja zachowac
  wszystkie trzy stany oraz roznice miedzy brakiem wlasciwosci a `null`.
- `fromOpenedLetter()` zapisuje `bcc: letter.bcc` tylko po nowym pelnym
  odczycie. `archiveLetterContent()` moze rzutowac brak wlasciwosci na `null`
  wylacznie jako reprezentacje do podgladu, odpowiedzi i eksportu.
  Takiego rzutu nie wolno zapisac z powrotem do starego rekordu jako nowej wiedzy.
  Sama
  normalizacja lub odczyt starego rekordu nie moze dodac trwalego `bcc:null`.
- Nie wykonywac automatycznej migracji starych scalonych rekordow. Nie da sie
  wiarygodnie ustalic, ktora czesc starego `cc` powstala z `DW`, a ktora z
  `UDW`. Nie kasowac takich danych i nie przepisywac braku `bcc` jako
  potwierdzonego `null`; nowe pelne odczyty maja juz zapisywac pola osobno.
- Eksport i szczegoly maja pokazywac `UDW` jako osobna etykiete wylacznie dla
  rzeczywiscie odczytanego, niepustego `bcc`; `null` i wlasciwosc nieobecna
  nie tworza etykiety. Obie funkcje `filterVisibleArchive()` i `filterLetters()`
  oraz `contactsFromArchiveWithAliases()` maja objac `bcc` bez przedstawiania
  go jako DW i bez zmiany `party` lub identyfikatorow rekordow.
- Rozszerzyc `LetterTxtInput` i `letterFileParties()` o `bcc`. Przekazac je
  rowniez w recznie skladanym `onExportLetter`; `archiveLetterTxt()` ma
  korzystac z rozszerzonego `archiveLetterContent()`. Eksport pojedynczego TXT,
  zbiorczy ZIP i deterministyczne nazwy plikow maja widziec UDW osobno od DW.
- Wszystkie konstruktory i fixture `LetterContent` zaktualizowac jawnie, aby
  `tsc` wykazal kazdego konsumenta. Nie zostawiac niejawnego `undefined` w
  nowym, wymaganym `LetterContent.bcc`.
- `ReplyAllPrefill` i `composeDraft` maja przenosic UDW do osobnego `udw`.
  Zakres `Tylko DW` korzysta wylacznie z `cc`, nigdy z `bcc`; `Tylko DO`
  pozostaje bez zmian. Odpowiedz wszystkim z kopii nadawcy zachowuje UDW jako
  UDW, bez przenoszenia go do adresata ani DW. Nie wolno promowac samych
  odbiorcow UDW do innego pola tylko po to, aby uzyskac niepusty prefill.
  Kompletna zmiane odpowiedzi wdrozyc razem z formularzem w sekcji 3.3.
- W kopii odbiorcy nie ma `bcc`, wiec odpowiedzi korzystaja tylko z widocznych
  pol. Istniejace pomijanie aktualnej postaci nadal obowiazuje; jesli serwer
  pokazal odbiorce UDW tylko jego wlasne `DW`, zakres `Tylko DW` ma zakonczyc
  sie istniejacym pustym wynikiem, a nie proba rekonstrukcji odbiorcow.
- Nie zmieniac parsera listingu ani zawijania tresci. Nie przenosic do modelu
  zalozen z innych programow pocztowych; jedynym zrodlem jest widok Arkadii.

#### Testy do napisania przed implementacja

1. Parser i pelny odczyt rozdzielaja jednoliniowe `Do`, `DW` i `UDW` na `to`,
   `cc` i `bcc`. Zadna kombinacja nie zapisuje UDW w `cc` ani DW w `bcc`.
2. Cztery przypadki perspektyw: nadawca, odbiorca `Do`, odbiorca `DW` i
   odbiorca UDW. Ostatni ma siebie w `cc`, brak `bcc` i brak informacji o
   pozostalych ukrytych odbiorcach; plugin nie rekonstruuje UDW.
3. Osobno lamane `Temat`, `Do`, `DW` i `UDW`, kazde z jedna oraz z kilkoma
   kontynuacjami; wynik ma zawierac wszystkie fragmenty w kolejnosci i byc
   polaczony dokladnie jedna spacja. Kontynuacja UDW trafia tylko do `bcc`.
4. Puste `Do` z kontynuacja bez spacji poczatkowej oraz wielolinijkowe `Do`
   z przecinkami i spojnikiem bez lokalnej normalizacji lub deduplikacji.
5. Regresja jednoliniowych `Od`, `Temat`, `Do` i `DW`: ich dotychczasowe
   wartosci pozostaja identyczne, a brak UDW daje `bcc=null` przy nowym
   pelnym odczycie.
6. Nieznana linia przed `Data` przerywa kontekst kontynuacji. Linia przed
   pierwszym obslugiwanym naglowkiem nie moze utworzyc ani zmienic wartosci.
   Osobno: linia zlozona wylacznie z bialych znakow nie jest kontynuacja,
   nie dokleja pustego fragmentu i przerywa kontekst.
7. `Data` zamyka naglowki, a wciete i puste linie body pozostaja bajtowo w
   tresci, rowniez gdy wygladaja jak kontynuacja.
8. Archiwum zachowuje `bcc` przy zapisie, ponownym otwarciu, obu funkcjach
   filtrowania, kontaktach i eksporcie. Osobno sprawdzic `bcc` jako napis,
   `null` oraz wlasciwosc nieobecna w starym rekordzie; `validArchiveHeaders()`
   i ponowny zapis nie moga zmienic nieobecnosci w `null`. Rzut do podgladu
   nie moze zostac zapisany z powrotem jako nowa wiedza, a starych scalonych
   rekordow nie wolno automatycznie rozdzielac.
9. Szczegoly UI, pojedynczy TXT, zbiorczy ZIP i nazwy plikow pokazuja lub
   uwzgledniaja osobno `DW` i `UDW`, rowniez przez reczny `onExportLetter`.
   Lamane wartosci zachowuja sie po ponownym otwarciu i eksporcie, bez zmiany
   etykiet lub kolejnosci.
10. Testy integracyjne obejmuja kopie nadawcy i odbiorcy, ale nie dopisuja
    niewidocznych pol. Uzywaja wylacznie syntetycznych nazw i tresci.
11. Kazdy nowy test najpierw ma zakonczyc sie czerwienia na starym kodzie.
    Dopiero potem test i poprawka trafiaja do jednego commita.

### 3.3 UDW przy tworzeniu listu

#### Potwierdzony protokol i braki

`~udw` jest potwierdzone w protokole, ale `ComposeInput` i `EditorSession`
nie implementuja UDW. Formularz, `ComposeValidationInput`, `composeDraft`,
walidacja, advisory i handler rowniez nie maja tego pola. Zanonimizowane
zapisy konsoli dokumentuja dwa warianty odpowiedzi: `Imie dodane do listy
UDW.` dla jednego argumentu oraz `Imiona dodane do listy UDW.` dla wielu
argumentow. Jedna komenda `~udw` moze zawierac wielu odbiorcow rozdzielonych
przecinkami, z dodatkowymi spacjami i roznica wielkosci liter. Potwierdzenie
i powrot do tego samego numeru wiersza nie oznaczaja tresci, wysylki ani
zamkniecia edytora. Dopiero kolejny wpis tworzy nastepny numerowany wiersz.

Po wpisaniu tresci i `**` odpowiedz `List jest gotowy do wyslania.`
potwierdzila zapis listu z UDW w niewyslanych, nie fizyczna wysylke ani
doreczenie. Jednoliniowy naglowek szczegolow listu pokazal wielu odbiorcow
UDW z przecinkami i koncowym ` i `, zachowana kolejnosc roznych osob oraz
mozliwosc pustego `Do`. Serwer deduplikuje powtorzenia w obrebie UDW
niezaleznie od wielkosci liter, ale nie miedzy `Do`, `DW` i `UDW`; ta sama
osoba moze pozostac w DW i UDW. Odpowiedz w liczbie mnogiej wystapila takze
wtedy, gdy po deduplikacji zostal jeden unikalny wpis, wiec nie wolno wyliczac
z niej liczby zapisanych osob. Samo UDW bez tresci nadal pozwala porzucic
edytor przez `~q` z odpowiedzia `Zaniechane. Brak tekstu.`.

Nadal nie wiadomo, jak serwer odpowiada przy blednym imieniu UDW, wielu
osobnych komendach `~udw` w jednym edytorze, nazwach wielowyrazowych, liscie
rozdzielonej wylacznie spacjami ani po przekroczeniu ewentualnego limitu
odbiorcow. Nie potwierdzono klas GMCP nowych odpowiedzi, analogicznych
komunikatow dla `~dw`, rzeczywistej wysylki lub doreczenia przez zwierze oraz
lamanych naglowkow UDW. Nie wolno wymyslac tych odpowiedzi ani przenosic
zalozen z poczatkowego etapu adresata na edytor z otwarta trescia. Pomoc nie
opisuje tez promptow i odpowiedzi podtrybow `~a`, `~i` oraz `~p`, wiec
pozostaja one poza zakresem.

#### Decyzja projektowa

- Dodac opcjonalne `UDW` do formularza, `ComposeValidationInput`,
  `composeDraft`, czyszczenia szkicu, podpowiedzi, walidacji i advisory.
  Pole ma uzywac tych samych lokalnych regul znakow, separatorow i grup co DW,
  ale pozostawac niezalezne od `adresat` i `dw`. Ta decyzja interfejsu nie
  jest twierdzeniem, ze serwer potwierdzil juz nazwy wielowyrazowe w UDW.
- Walidacja odbiorcow: co najmniej jedno niepuste pole sposrod `adresat`, `dw` i `udw`.
  Puste `Do` jest poprawne przy co najmniej jednym poprawnym DW albo
  UDW; zupelnie puste `Do`, `DW` i `UDW` nadal zwracaja blad. Nieprawidlowa
  zawartosc dowolnego niepustego pola blokuje wysylke. Dotychczasowe reguly
  tresci i tematu pozostaja bez zmian.
- `composeDraft.udw` objac wszystkimi sciezkami: `applyReplyPrefill()`,
  snapshotem przed asynchronicznym prefill, `replyTo()`, `writeTo()`,
  `clearCompose()`, `composeClearSeq`, recznym czyszczeniem pol, sukcesem i
  budowa `input`. Zwykla odpowiedz oraz nowy list maja czyszcic `udw`, aby nie
  zostawic ukrytych odbiorcow z poprzedniego szkicu. Zmiana zakladki nie czysci
  szkicu zgodnie z sekcja 1.
- `ReplyAllPrefill` otrzymuje `udw`. `Tylko DW` uzywa wylacznie `cc`, a zwykle
  `Tylko DO` pozostaje bez zmian. Odpowiedz wszystkim przenosi `bcc` do `udw`
  i zachowuje dotychczasowe reguly zwyklych `to`/`cc`, w tym ich istniejaca
  promocje. Nie stosowac takiej promocji dla UDW: samo `bcc` ma dac wysylalny
  prefill z pustym `adresat` i `dw`, a nie wynik `empty`.
- Handler najpierw rozwinie dokladna, niekolidujaca lokalna grupe przez
  istniejace `expandLocalGroup()`. Nastepnie zachowa wynik jako jedna
  surowa wartosc UDW: kolejnosc, powtorzenia, wielkosc liter i separatory maja
  pozostac bez zmian. Deduplikacje wykonuje serwer; plugin nie moze jej
  wykonywac lokalnie ani wnioskowac wyniku na podstawie odpowiedzi.
- `unknownRecipients()` ma objac rowniez UDW. `splitRecipients()` i
  `knownRecipientNames()` pozostaja narzedziami advisory, w tym ochrona
  znanych nazw wielowyrazowych przed blednym podzialem. Ostrzezenie nadal
  tylko informuje i nie blokuje wysylki. Alias kolidujacy z grupa nadal
  wygrywa z rozwinieciem grupy.
- Do `EditorSession` przekazac `udw?: string`, nie liste odbiorcow. Zasada
  brzmi: nie dzielic pola UDW na osobne komendy i nie uzywac `split(/\s+/)`
  ani `splitRecipients()` do rzeczywistej wysylki. Surowe `adresat` i `dw`
  zachowuja dotychczasowy kontrakt.
- Po potwierdzeniu gotowosci edytora, a przed pierwsza linia tresci, wyslac
  co najwyzej jedna komende `~udw <pelna-wartosc>`. Poczekac na jedna
  odpowiedz dokladnie zgodna z `Imie dodane do listy UDW.` albo `Imiona
  dodane do listy UDW.`. Potwierdzenie i powrot tego samego numeru wiersza
  nie oznaczaja tresci, wysylki ani zamkniecia edytora.
- Tresc i `**` wyslac dopiero po jednym potwierdzeniu UDW. Tresc
  nie moze wyprzedzic potwierdzenia UDW. Puste UDW nie wysyla zadnej komendy
  i pozostawia dotychczasowa sekwencje adresat/temat/DW/tresc bez zmian.
- Brak potwierdzenia, nieznana odpowiedz lub rozpoznany blad maja zatrzymac
  transakcje przed trescia i `**`. Szkic z UDW zostaje w formularzu, nie
  wolno pokazac sukcesu ani wyczyscic pol. Nie wysylac `~q` w ciemno;
  kontrolowane zamkniecie jest dopuszczalne tylko przy potwierdzonym
  otwarciu edytora i zgodnie z zasadami bezpiecznego timeoutu.
- Implementacja ma byc fail-closed dla nieznanych odpowiedzi: zatrzymanie
  przed trescia jest wazniejsze niz zgadniete zamkniecie edytora. Nie
  dokumentowac nieznanego bledu jako potwierdzonego zachowania serwera.
- Pole formularza UDW dotyczy tworzenia listu i odpowiedzi przygotowywanych
  z kopii nadawcy. Odczyt, rozdzielenie `cc`/`bcc`, perspektywy kopii, archiwum
  i eksport przygotowuje sekcja 3.2, natomiast `ReplyAllPrefill`, prefill,
  walidacja pustego `Do`, formularz i edytor wdrazac razem w kroku 3. Po kroku
  2 nie moze powstac odpowiedz z UDW, ktorej formularz nie umie wyslac. Zadna
  sciezka nie moze scalac UDW z DW ani rekonstruowac niewidocznych odbiorcow.

#### Testy do napisania przed implementacja

1. Formularz zawiera `UDW (opcjonalnie)` z podpowiedziami jak DW. Draft
   przetrwa zwykly rerender i zmiane zakladki, a `Wyczysc pola listu`,
   `replyTo()`, `writeTo()`, `clearCompose()`, `composeClearSeq`, reczne
   czyszczenie, snapshot prefill oraz sukces wysylki obejmuja rowniez UDW.
2. Walidacja formularza i handlera przyjmuje poprawne separatory, odrzuca
   zakazane znaki i wolny spojnik `i`, a puste UDW jest dozwolone. Puste `Do`
   przechodzi z poprawnym samym DW i z poprawnym samym UDW, natomiast trzy
   puste pola odbiorcow sa odrzucane. Kazde niepuste pole walidowane osobno.
3. Rozwiniecie grupy, konflikt grupy z aliasem, advisory nieznanych osob oraz
   znane nazwy wielowyrazowe obejmuja wszystkie trzy pola; `unknownRecipients()`
   uwzglednia UDW bez zmiany tokenizacji wartosci przekazanej do edytora.
4. Po ewentualnym rozwinieciu grupy surowa wartosc UDW zachowuje kolejnosc,
   powtorzenia, wielkosc liter, mieszane separatory i dodatkowe spacje.
   Advisory moze tokenizowac kopie, ale wartosc przekazana do edytora pozostaje
   jednym napisem i nie podlega lokalnej deduplikacji.
5. Dla zera, jednego i wielu odbiorcow UDW komendy sa wysylane sekwencyjnie:
   `napisz list`, potwierdzone etapy naglowkow, gotowosc edytora, co najwyzej
   jedno `~udw <pelna-wartosc>`, jedno potwierdzenie, dopiero potem tresc i
   `**`. Wielu odbiorcow nigdy nie powoduje kilku komend `~udw`.
6. Osobno sprawdzic dokladne potwierdzenia w liczbie pojedynczej i mnogiej,
   w tym odpowiedz mnoga po powtorzeniach redukowanych przez serwer do jednego
   wpisu. Brak potwierdzenia oznacza zero linii tresci i zero `**`; powtorzony
   numer wiersza nie przesuwa licznika tresci i nie konczy operacji wynikiem
   `wyslany` albo `gotowy`.
7. Puste UDW pozostawia wszystkie obecne komendy i ich kolejnosc identyczne.
   Timeout, anulowanie i nieznana odpowiedz nie wyciekaja trescia do gry ani
   nie wysylaja nieuzasadnionego `~q`.
8. `Zaniechane. Brak tekstu.` po wczesniejszym potwierdzeniu UDW korzysta z
   poprawki z sekcji 3.1 i konczy sie spokojnym porzuceniem.
9. Blad lub niepewny wynik zachowuje caly szkic z UDW i pozwala ponowic bez
   duplikowania starej sesji; dopiero wynik `wyslany` albo `gotowy` czysci
   formularz i uruchamia dotychczasowe odswiezenia.
10. Odpowiedzi: `Tylko DO` uzywa glownych adresatow, `Tylko DW` wylacznie `cc`,
    a odpowiedz wszystkim przenosi `bcc` do `udw`. Odbiorca UDW z wlasnym
    `cc` i pomijaniem aktualnej postaci daje istniejacy pusty wynik. Samo
    `bcc` daje prefill z pustym `adresat` i `dw`, nigdy nie jest promowane i
    przechodzi walidacje oraz transakcje edytora. Zwykla odpowiedz czysci UDW.
11. Testy uzywaja wylacznie syntetycznych nazw i mockowanego transportu.
    Nie wysylac probnych listow ani polecen do gry bez osobnej zgody.

## 4. Lokalne usuwanie jednego aliasu

### Ocena i rekomendacja

Funkcja uzupelnia istniejace czyszczenie calego lustra i nie wymaga zmiany
modelu danych. Rekomendowany jest widoczny przycisk `Usun` przy kazdym
aliasie, zabezpieczony wspolnym `guardDeleteButton`. Operacja ma usunac
wylacznie jeden wpis z lokalnego `importedAliases`. Nie wolno jej laczyc z
edycja aliasow w grze ani z usuwaniem imion, grup, listow lub archiwum.

Nie sa potrzebne: migracja magazynu, nowy format eksportu, lista tombstone,
modal, operacja asynchroniczna, `runExclusive`, blokada busy ani nowa komenda
transportowa. Ponowny import ma nadal podmieniac cale lustro pelnym stanem z
gry, wiec moze przywrocic lokalnie usuniety alias, jesli nadal istnieje na
serwerze. Jest to swiadomy i pozadany skutek pracy na lustrze, bez listy
tombstone.

### Istniejacy model danych

- `ImportedAlias` zawiera `name` oraz `targets`; lista jest trzymana pod
  `ALIASES_KEY` i zapisywana przez `saveImportedAliases()`.
- Trwala ksiazka imion jest osobno pod `PEOPLE_KEY`, a grupy pod `GROUPS_KEY`.
  Import aliasow dopisuje ich odbiorcow do `people` przez `unionPeople()`.
- Eksport i import JSON ksiazki nie obejmuje aliasow i nie powinien sie
  zmieniac.
- `cleanAliases()` deduplikuje nazwy dokladnie, a nie bez wielkosci liter.
  Usuwanie musi wiec filtrowac dokladnie `alias.name` przechwycone z wybranego
  wiersza. Nie wolno dopasowywac nazwy case-insensitive ani odczytywac jej z
  tekstu przycisku, bo mogloby usunac wiecej niz jeden wpis.
- `setImportedAliases()` jest wystarczajaca, synchroniczna aktualizacja stanu.
  Nie ma potrzeby dodawac rewizji ani osobnego mechanizmu kolejki.

### Docelowy handler i zakres mutacji

Naturalny kontrakt UI to `onDeleteAlias?(name: string): void`. Handler w
`src/arkmail/index.ts` powinien:

1. Odfiltrowac z `ui.state.importedAliases` dokladnie przekazana nazwe.
2. Jesli liczba wpisow sie nie zmienila, zakonczyc jako no-op: bez zapisu, bez
   komunikatu sukcesu i bez udawania usuniecia nieistniejacego aliasu.
3. Zapisac nowa liste przez `saveImportedAliases()` i ustawic ja przez
   `setImportedAliases()`.
4. Wywolac `rebuildContacts()` i pokazac komunikat wyraznie rozrozniajacy
   usuniecie lokalne od usuniecia w grze oraz potwierdzajacy zachowanie imion.

Pozostale aliasy zachowuja kolejnosc i swoich odbiorcow. Nie wolno wywolywac
`savePeople()`, `saveGroups()`, `onClearAddressBook`, importera ani transportu.
Istniejace `onClearAliases` pozostaje osobna operacja i ma nadal czyscic cale
lustro. Format magazynu, eksport, archiwum i `contactsFromArchiveWithAliases`
nie wymagaja zmian.

### Imiona, kontakty pochodne, podpowiedzi i grupy

Trwale `people` i grupy pozostaja identyczne. Kazde imie dopisane wczesniej z
aliasu nadal istnieje w ksiazce adresowej i w `personSource()`, niezaleznie od
pozniejszego usuniecia aliasu.

`rebuildContacts()` jest konieczne, mimo ze `people` sie nie zmienia. Bez
niego stary `mailAlias` i zrodlo `alias` moglyby pozostac w pochodnym stanie.
Po przeliczeniu:

- wspolny odbiorca dwoch aliasow zachowuje powiazanie z pozostalym aliasem;
- odbiorca obecny w korespondencji zachowuje kontakt i liczniki, ale traci
  powiazanie z usunietym aliasem;
- kontakt istniejacy wylacznie jako pochodna usuwanego aliasu znika z
  wyliczanej listy `contacts`, lecz jego imie nadal pozostaje w `people`, w
  ksiazce adresowej i w podpowiedziach adresatow.

To ostatnie zachowanie jest zgodne z obecnym kontraktem kontaktow: lista jest
wyliczana z korespondencji i aktualnych aliasow, a nie z calej ksiazki imion.
Nie nalezy doklejac `people` do `contacts` tylko dla tej funkcji, bo zmieniloby
to wczesniejsza decyzje o zakresie kontaktow i rozszerzyloby znacznie cala
zmiane. Wymaganie zachowania imion jest zapewnione przez nietkniety `people`;
znikniecie wylacznie pochodnego wiersza nie jest usunieciem imienia.

Po aktualizacji `importedAliases` i przeliczeniu kontaktow usuniety alias
znika rowniez jako token podpowiedzi. Imiona jego odbiorcow pozostaja. Konflikt
nazwy grupy z aliasem jest cecha wyliczana przez `groupAliasConflict()`, wiec
usuniecie konfliktowego aliasu moze ponownie udostepnic niepusta grupe w
podpowiedziach bez modyfikowania samej grupy.

### Przycisk i responsywnosc

- Kazdy wiersz ma miec widoczny `Usun`, obok istniejacego `Napisz`, z atrybutem
  `data-alias-delete` jednoznacznie powiazanym z nazwa aliasu.
- Klasy: `popup-btn popup-btn--control popup-btn--danger popup-btn--ghost`.
  Nie dodawac wlasnych kolorow ani stalej szerokosci. Stan uzbrojenia ma
  wykorzystywac istniejacy selektor `[data-armed="1"]` i zmienne motywu.
- `title` i `aria-label` maja wskazywac alias oraz lokalny zakres operacji.
  Pierwszy klik tylko uzbraja, drugi przekazuje nazwe dokladnie raz. Wspolny
  guard zapewnia tez przywrocenie etykiety i timer; nie tworzyc osobnego modala.
- Rekomendowany jest maly kontener akcji dla `Napisz` i `Usun`: flex, zawijanie,
  odstep oparty na skali oraz naturalna szerokosc przyciskow. Na szerokim
  widoku tekst zajmuje dostepna przestrzen, a akcje pozostaja obok. Na waskim
  tekst moze zajac caly wiersz, a przyciski maja zostac obok siebie, az do
  braku miejsca, zamiast rozciagac sie na cala szerokosc lub wychodzic poza
  panel.
- Obecna notatka `Aliasy edytujesz i usuwasz w grze.` oraz tooltip importu
  stana sie niepelne. Musza rozrozniac lokalne usuwanie lustra od edycji i
  usuwania w grze oraz informowac, ze ponowny import moze przywrocic wpis.

### Testy do napisania przed implementacja

Najpierw lokalny dowod czerwieni na starym kodzie, potem testy i implementacja
w jednym commicie. Bez uruchamiania lokalnej macierzy E2E.

1. `kontaktySections.test.ts`: kazdy alias ma `Usun` z klasami danger, wlasciwym
   `title` i `aria-label`; pierwszy klik nie wywoluje handlera, drugi przekazuje
   dokladna nazwe wybranego aliasu dokladnie raz.
2. Dwa wpisy o podobnych nazwach, rozniace sie wielkoscia liter: usuwany jest tylko
   dokladnie wybrany, a pozostale zachowuja kolejnosc i `targets`.
3. Handler integracyjny: zmienia sie wylacznie `ALIASES_KEY` i
   `importedAliases`; `people`, `PEOPLE_KEY`, grupy i `GROUPS_KEY` sa identyczne
   przed i po operacji.
4. Transport: zawartosc wyslanych komend przed i po usunieciu jest identyczna;
   operacja nie uzywa `runExclusive` i nie ustawia operacji sieciowej.
5. Podpowiedzi: usuniety alias znika jako token, a wszystkie jego imiona nadal
   podpowiadaja sie z `people`.
6. Kontakty pochodne: stare `mailAlias` i zrodlo `alias` znikaja; wspolny
   odbiorca dwoch aliasow zachowuje powiazanie z pozostalym aliasem.
7. Odbiorca obecny tylko w usuwanym aliasie znika z pochodnych `contacts`, ale
   pozostaje w `people`; odbiorca z korespondencji zachowuje kontakt i liczniki.
8. Trwalosc: po usunieciu wykonac `flush()` na tym samym backendzie, zamknac
   i ponownie otworzyc magazyn, a dopiero potem odczytac stan. Usuniety wpis
   nie wraca, pozostale aliasy odczytuja sie 1:1. Sama operacja UI pozostaje
   synchroniczna; test nie udaje trwalosci na podstawie samego RAM.
9. Ponowny import pelnego stanu z gry moze przywrocic alias istniejacy nadal na
   serwerze, bez duplikowania i bez usuwania imion z `people`.
10. Brakujaca nazwa jest no-op bez zapisu i bez falszywego komunikatu sukcesu.
11. `onClearAliases` nadal czysci cale lustro, a czyszczenie calej ksiazki
    zachowuje swoj szerszy, dotychczasowy zakres.
12. Konflikt grupy: usuniecie jedynego konfliktowego aliasu przywraca podpowiedz
    niepustej grupy bez zmiany jej nazwy i czlonkow.
13. `uiStage11.test.ts`: komunikaty i notatki jednoznacznie opisuja operacje
    lokalna, zachowanie imion, brak zmiany w grze i skutek ponownego importu.
14. `uiStyles.test.ts` i `responsiveScale.test.ts`: kontener akcji ma naturalna
    szerokosc, zawijanie i poprawne warianty wide/narrow. Po buildzie sprawdzic
    lokalnie `/fake` w obu motywach i przy zwiekszonej skali; same testy CSS nie
    sa dowodem rzeczywistego ukladu pikseli.

## 5. Plan wdrozenia

### Krok 1: poprawne porzucenie pustego edytora

- [ ] Dodac wskazane wyzej testy i sprawdzic ich czerwien lokalnie.
- [ ] Obslugiwac `Zaniechane. Brak tekstu.` jako zakonczenie `zaniechany`.
- [ ] Zachowac dotychczasowa obsluge dokladnego `Zaniechane.`.
- [ ] Uruchomic testy edytora, handlera UI i pelny zestaw wymagany dla kodu.
- [ ] Zapisac test i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 2: pelne i rozdzielone odczyty naglowkow

- [ ] Dodac wskazane wyzej testy kontynuacji, rozdzielenia DW/UDW i czterech
      perspektyw; sprawdzic ich czerwien lokalnie na starym kodzie.
- [ ] Dodac do `PagerSession` jednoznaczny stan ostatniego naglowka oraz
      sklejanie kontynuacji przed `Data`, z osobnymi polami `cc` i `bcc`.
- [ ] Rozszerzyc `LetterContent`, `ArchiveHeaders`, szczegoly UI i eksport o
      UDW bez scalania z DW; zachowac trzy stany `bcc` w magazynie oraz jawnie
      oddzielic rzut do podgladu od zapisu nowej wiedzy.
- [ ] Objac `bcc` walidacja archiwum, upsertem, oboma filtrami, kontaktami,
      pojedynczym i zbiorczym eksportem oraz nazwami plikow. Zaktualizowac
      wszystkie konstruktory `LetterContent` wykazane przez `tsc`.
- [ ] Sprawdzic kopie nadawcy i odbiorcow, brak rekonstrukcji UDW, brak
      automatycznej migracji starych scalonych rekordow, biala linie przed
      `Data`, granice body oraz wplyw na archiwum, kontakty, wyszukiwanie i
      eksport. Nie wdrazac jeszcze czesciowej odpowiedzi z UDW bez formularza.
- [ ] Uruchomic testy parsera, pagera, archiwum, kontaktow, eksportu, UI i
      pelny zestaw wymagany dla kodu.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 3: UDW przy tworzeniu listu

- [ ] Dodac wskazane wyzej testy formularza, walidacji, odpowiedzi, surowej
      wartosci UDW, transakcji edytora i handlera; sprawdzic ich czerwien
      lokalnie.
- [ ] Dodac niezalezne pole UDW do formularza, walidacji, advisory i handlera,
      rozszerzyc `composeDraft` i `ReplyAllPrefill` o `udw` oraz objac wszystkie
      sciezki czyszczenia i konfliktu asynchronicznego prefill.
- [ ] Dopuszczyc puste `Do` przy poprawnym DW/UDW, odrzucac trzy puste pola
      odbiorcow i umozliwic odpowiedz wszystkim z samym `bcc` bez promocji.
      Zachowac istniejace reguly zwyklych `to`/`cc` i zakresu `Tylko DW`.
- [ ] Przekazac do `EditorSession` jedna surowa wartosc UDW, wyslac co najwyzej
      jedno `~udw`, poczekac na odpowiedz w liczbie pojedynczej albo mnogiej
      i zatrzymywac niepotwierdzona transakcje przed trescia oraz `**`.
- [ ] Sprawdzic puste UDW jako pelna regresje obecnej sekwencji, zachowanie
      szkicu przy bledzie oraz bezpieczne timeouty i anulowanie.
- [ ] Uruchomic testy walidacji, odbiorcow, edytora, handlera, UI i pelny
      zestaw wymagany dla kodu. Nie wykonywac prob w grze bez osobnej zgody.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 4: reset filtrow i ochrona kontekstu

- [ ] Dodac testy zmiany skrzynki, zakladki, podwidoku i poznej odpowiedzi.
- [ ] Sprawdzic ich czerwien lokalnie na starym kodzie.
- [ ] Wprowadzic jednoznaczny reset swiadomej zmiany kontekstu zgodnie z pelna
      macierza z sekcji 1, ochrona `jumpTo()` i bez kasowania `composeDraft`.
- [ ] Sprawdzac blokade przed zmiana `activeBox`; odrzuconej zmiany nie
      kolejkowac i nie wykonywac dla niej ogolnego anulowania transakcji.
- [ ] Dodac rewizje kontekstu oraz generacje polaczenia i magazynu do
      wyszukiwania. Rozdzielic obowiazkowe ksiegowanie listingu i idempotentne
      archiwum od mutacji UI tylko dla aktualnej rewizji.
- [ ] Obsluzyc rowniez pozny pusty wynik, pozny blad, zmiane generacji i
      warunkowe czyszczenie zajetosci wylacznie przez wlasciwa operacje.
- [ ] Sprawdzic zachowanie wszystkich draftow przy rerenderze, otwarciu listu,
      zwyklej zmianie zakladki oraz zmianie skrzynki.
- [ ] Uruchomic testy wyszukiwania, filtrow, Usuwania, UI oraz pelny zestaw.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 5: usuniecie diagnostyki

- [ ] Oddzielic testy funkcjonalne od odczytu rejestrow diagnostycznych.
- [ ] Dodac czerwony lokalnie test statyczny obecnosci diagnostyki w `src`,
      swiezym `build/arkmail/index.ts` i paczce roboczej w katalogu
      tymczasowym. Nie nadpisywac historycznego stabilnego ZIP.
- [ ] Usunac trzy mechanizmy oraz wszystkie ich wywolania i kontrolki UI,
      w tym starsze rejestry obecne juz w 1.30.25, nie tylko diff debug.
- [ ] Zachowac funkcjonalne typy, anulowanie, timery, ETA, podsumowania,
      poprawki debug.2 i istniejace zabezpieczenia wydania.
- [ ] Usunac pozostalosci prerelease/debug z `scripts/build.js`,
      `scripts/make_release_zip.py`, `scripts/release.mjs` i
      `tests/releaseLayout.test.mjs`; dodac negatywny test wersji prerelease.
- [ ] Zbudowac bundle i paczke robocza, sprawdzic oba pliki paczki oraz brak
      nowych komend do gry. Nie tworzyc jeszcze nowego stabilnego ZIP.
- [ ] Uruchomic testy transportu, sesji, pobierania, timingu, release i UI oraz
      pelny zestaw. Nastepnie potwierdzic CI i wykonac zdalne testy E2E
      wlasciwe dla zmienionego kodu, bez lokalnej macierzy.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 6: lokalne usuwanie jednego aliasu

- [ ] Dodac wskazane wyzej testy i sprawdzic ich czerwien lokalnie.
- [ ] Dodac `onDeleteAlias?(name: string)` oraz minimalny handler zmieniajacy
      wylacznie lokalna liste aliasow, z ochrona no-op.
- [ ] Dodac `Usun` pod wspolnym guardem, poprawic opisy i responsywny uklad
      akcji bez wlasnych kolorow i bez zmian na serwerze.
- [ ] Sprawdzic zachowanie `people`, grup, kontaktow pochodnych, podpowiedzi,
      ponownego importu i istniejacego czyszczenia wszystkich. Trwalosc
      potwierdzic przez `flush()` i ponowne otwarcie tego samego backendu.
- [ ] Uruchomic testy aliasow, ksiazki, kontaktow, UI, stylow i pelny zestaw
      wymagany dla kodu. Nie uruchamiac lokalnej macierzy E2E.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 7: wydanie i zamkniecie dokumentu

- [ ] Potwierdzic, ze wszystkie poprzednie kroki sa na `main` i maja zielone
      CI. Ustalic kolejny, stabilny numer semver `X.Y.Z` bez prerelease.
- [ ] Przed commitem wersji usunac ten roboczy dokument, jego test kontrolny
      oraz wyjatek jego nazwy w `tests/repo-hygiene.test.mjs`. Nie zostawiac
      tego porzadkowania na commit po release.
- [ ] Podbic wersje we wszystkich wymaganych miejscach i zbudowac nowy,
      wersjonowany stabilny ZIP. Historycznych ZIP nie nadpisywac; poprzedni
      stabilny ZIP usunac z `releases/` zgodnie z testem higieny.
- [ ] Zbudowac nowa paczke dwukrotnie z tego samego zrodla, porownac SHA-256,
      sprawdzic dokladnie `index.ts` i `plugin.json`, zgodnosc wersji oraz brak
      diagnostyki. Uruchomic pelny zestaw przed commitem.
- [ ] Zapisac ostateczne drzewo jednym commitem, zweryfikowac sciezki i zielone
      CI. Tag i GitHub Release utworzyc dopiero z tego sprawdzonego HEAD.
- [ ] Opublikowac `ArkMail vX.Y.Z` z dokladnie jednym assetem
      `arkmail_X_Y_Z.zip`; hash assetu ma byc identyczny z nowym ZIP w `main`.
- [ ] Zweryfikowac tag, asset, hash i zgodnosc wydania z najnowszym `main`.
      Po tagu nie dodawac w tej pracy zadnych commitow, ktore wyprzedzilyby
      wydanie. Dokument i jego straznik znikaja przed utworzeniem tagu.
- [ ] Nie wykonywac zadnych dzialan w katalogu pluginow bez osobnego rozkazu.
      Nie usuwac historycznych tagow ani GitHub Releases debug bez osobnej
      decyzji.

## 6. Kryteria zakonczenia

Kazdy punkt uznaje sie za wykonany dopiero po sprawdzeniu zachowania testami,
przejsciu wymaganych kontroli i zapisaniu zmiany na `main`. Dla zmian kodu
wydanie jest czescia tej samej pracy. Dokumentu nie usuwac, dopoki pozostaje
jakikolwiek niewykonany element powyzszego zakresu.

Ostateczny stan ma spelniac wszystkie warunki:

- filtry sa czyszczone recznie oraz przy swiadomej zmianie kontekstu;
- stare drafty i pozne odpowiedzi nie zmieniaja nowego widoku;
- rerender i odczyt listu w wynikach zachowuja zamierzone dzialanie;
- w wersji stabilnej nie ma przycisku `Diag`, trzech rejestrow ani ich
  instrumentacji;
- pusty edytor konczy sie poprawnie dla obu potwierdzonych komunikatow;
- kopia nadawcy zachowuje osobno `Do`, `DW` i `UDW`, a kopia odbiorcy zawiera
  dokladnie pola zwrocone przez serwer; odbiorca UDW pozostaje DW do siebie,
  bez rekonstruowania niewidocznego UDW;
- `cc` i `bcc` sa rozdzielone w parserze, pagerze, archiwum, UI i eksporcie,
  a stare scalone rekordy nie sa automatycznie migrowane ani kasowane;
- `Tylko DW` nie korzysta z `bcc`, a odpowiedz wszystkim z kopii nadawcy
  przenosi UDW wylacznie do UDW;
- lamane `Temat`, `Do`, `DW` i `UDW` sa odczytywane w calosci, a ich pelne
  wartosci zachowuja sie w archiwum, odpowiedziach i eksporcie;
- jednoliniowe naglowki i wciete linie tresci pozostaja regresyjnie bez zmian;
- opcjonalne UDW jest dostepne przy tworzeniu listu, a co najwyzej jedna
  komenda zawierajaca pelna surowa wartosc pola ma jedno potwierdzenie przed
  wyslaniem tresci i `**`;
- niepotwierdzone UDW nie powoduje wyslania tresci, falszywego sukcesu ani
  utraty szkicu; puste UDW nie zmienia dotychczasowej transakcji;
- kazdy alias mozna usunac lokalnie osobnym przyciskiem z dwuklikiem, bez
  komendy do gry i bez zmiany aliasu na serwerze;
- usuniecie aliasu nie zmienia `people`, grup ani eksportu; kontakty pochodne
  i podpowiedzi sa przeliczane, a ponowny import zachowuje dotychczasowy sens;
- testy funkcjonalne nie zaleza od usuwanego mechanizmu diagnostycznego;
- paczka i GitHub Release odpowiadaja aktualnemu kodowi;
- roboczy dokument i jego test zostaly usuniete dopiero po wykonaniu calosci.
