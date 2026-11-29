# Plan wdrozenia poprawek ArkMail

Status: dokument roboczy, przygotowany 2026-11-29 dla wersji 1.30.26.
Ma zachowac wyniki analizy niezaleznie od historii czatu. Usunac ten dokument
i jego test kontrolny po wykonaniu, zweryfikowaniu oraz wydaniu wszystkich
opisanych ponizej poprawek.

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
  pelny, niefiltrowany widok nowej skrzynki.
- Zmiana zakladki lub podwidoku czysci filtry wlasciwe dla opuszczanego
  kontekstu; powrot nie pokazuje starych wartosci.
- Dla nowej skrzynki wykonywane jest dokladnie jedno pelne odswiezenie bez
  starego zapytania.
- Usuwanie startuje w nowej skrzynce z pustym zapytaniem i nie ponawia
  poprzedniego filtra.
- Pozna odpowiedz nie zmienia UI nowego kontekstu.
- Zwykly rerender w tym samym kontekscie zachowuje wpisywany draft.
- Otwarcie listu w wynikach wyszukiwania zachowuje dotychczasowy kontrakt
  i nie powoduje niepozadanego odswiezenia wynikow.

### Testy do napisania przed implementacja

- Zmiana skrzynki z aktywnym wyszukiwaniem oraz z samym niewyslanym draftem.
- Wyjscie z zakladki i powrot do niej z wczesniej wpisanymi filtrami.
- Wyczyszczenie `state.search` i odpowiedniego schowka `stashedViews`.
- Jedno pelne odswiezenie nowej skrzynki i brak komendy ze starym filtrem.
- Reset Usuwania oraz jedno wyszukiwanie z pustym zapytaniem.
- Pozna odpowiedz nie odtwarza starego UI, ale nie psuje kontekstu numeracji.
- Draft przetrwa zwykly rerender, a odczyt listu w wynikach nie zmienia
  istniejacego zachowania.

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

Diagnostyka znajduje sie rowniez w stabilnym ZIP 1.30.26. Konieczna jest
wiec nowa paczka po usunieciu mechanizmow ze zrodla. Nie wykryto dodatkowych
kanalow `console.*`, globalnych obiektow debugujacych, telemetrii ani
wysylania rejestrow do sieci. Rejestry dzialaja w RAM, ale mimo to maja
zostac usuniete.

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
w `src` oraz w stabilnym ZIP. Najpierw ma on przejsc lokalnie jako czerwony
na obecnym kodzie.

## 3. Edytor i protokol

Pelna pomoc `~?` / `~h` zostala zapisana w `docs/PROTOCOL.md`. Obejmuje
`**`, `~q`, `~l`, `~L`, `~s`, `~a`, `~i`, `~c`, `~d`, `~n`, `~p`, `~dw`,
`~udw` oraz `!<komenda>`. Dokument zaznacza, ze ArkMail nie automatyzuje
obecnie wszystkich tych komend.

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
- ryzyko timeoutu i ogolnego bledu zamiast poprawnego zamkniecia;
- brak gwarancji, ze nie zostanie wyslane dodatkowe `~q`;
- brak zamkniecia nowego wariantu rowniez po wczesniejszym wlasnym timeoutcie;
- brak zdjecia zajetosci i zamkniecia modala przez handler UI.

Po poprawce wszystkie te przypadki maja konczyc sie spokojnym porzuceniem,
bez dodatkowej komendy i bez bledu dla uzytkownika.

`~udw` jest potwierdzone w protokole, ale `ComposeInput` i `EditorSession`
nie implementuja UDW. To osobna funkcja, niewchodzaca w zakres powyzszej
naprawy bez osobnej decyzji. Pomoc nie opisuje tez promptow i odpowiedzi
podtrybow `~a`, `~i` oraz `~p`, wiec nie wystarcza do ich bezpiecznej
automatyzacji.

## 4. Plan wdrozenia

### Krok 1: poprawne porzucenie pustego edytora

- [ ] Dodac wskazane wyzej testy i sprawdzic ich czerwien lokalnie.
- [ ] Obslugiwac `Zaniechane. Brak tekstu.` jako zakonczenie `zaniechany`.
- [ ] Zachowac dotychczasowa obsluge dokladnego `Zaniechane.`.
- [ ] Uruchomic testy edytora, handlera UI i pelny zestaw wymagany dla kodu.
- [ ] Zapisac test i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 2: reset filtrow i ochrona kontekstu

- [ ] Dodac testy zmiany skrzynki, zakladki, podwidoku i poznej odpowiedzi.
- [ ] Sprawdzic ich czerwien lokalnie na starym kodzie.
- [ ] Wprowadzic jednoznaczny reset swiadomej zmiany kontekstu, obejmujacy
      pola, stan wyszukiwania, schowki widokow oraz Usuwanie.
- [ ] Dodac ochrone przed zastosowaniem poznego wyniku wyszukiwania do nowego
      kontekstu bez utraty poprawnego kontekstu numeracji.
- [ ] Sprawdzic zachowanie draftu przy rerenderze i odczyt listu w wynikach.
- [ ] Uruchomic testy wyszukiwania, filtrow, Usuwania, UI oraz pelny zestaw.
- [ ] Zapisac testy i poprawke jednym commitem, nastepnie potwierdzic CI.

### Krok 3: usuniecie diagnostyki

- [ ] Oddzielic testy funkcjonalne od odczytu rejestrow diagnostycznych.
- [ ] Dodac czerwony lokalnie test statyczny obecnosci diagnostyki w zrodle
      i stabilnym ZIP.
- [ ] Usunac trzy mechanizmy oraz wszystkie ich wywolania i kontrolki UI.
- [ ] Zachowac funkcjonalne typy, anulowanie, timery, ETA i podsumowania.
- [ ] Odbudowac paczke i sprawdzic brak diagnostyki rowniez w jej `index.ts`.
- [ ] Uruchomic testy transportu, sesji, pobierania, timingu i UI oraz pelny
      zestaw. Nastepnie potwierdzic CI i wykonac zdalne testy E2E wlasciwe
      dla zmienionego kodu, bez lokalnej macierzy.

### Krok 4: wydanie i zamkniecie dokumentu

- [ ] Ustalic kolejny numer semver na podstawie faktycznie wdrozonego zakresu.
- [ ] Zbudowac deterministyczna paczke i sprawdzic jej zawartosc oraz SHA-256.
- [ ] Opublikowac GitHub Release odpowiadajacy najnowszemu kodowi `main`.
- [ ] Zweryfikowac tag, asset, hash i zgodnosc wydania z `main`.
- [ ] Nie wykonywac zadnych dzialan w katalogu pluginow bez osobnego rozkazu.
- [ ] Po zakonczeniu wszystkich prac usunac ten roboczy dokument, jego test
      kontrolny oraz wyjatek jego nazwy w `tests/repo-hygiene.test.mjs`
      w tym samym commicie porzadkujacym.

## 5. Kryteria zakonczenia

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
- testy funkcjonalne nie zaleza od usuwanego mechanizmu diagnostycznego;
- paczka i GitHub Release odpowiadaja aktualnemu kodowi;
- roboczy dokument i jego test zostaly usuniete dopiero po wykonaniu calosci.
