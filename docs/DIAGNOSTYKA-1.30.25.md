# ArkMail 1.30.25-debug.1

## Cel i zakres

Galez `debug/arkmail-1.30.25` zawiera wylacznie diagnostyke wydania 1.30.25.
Nie zmienia numeracji, paginacji, pagera, parsowania DW ani decyzji
operacyjnych. Jej wynikiem ma byc bezpieczny opis zachowania, nie zgadywana
przyczyna bledu.

Wydanie `1.30.25-debug.1` jest wydaniem wstepnym do recznej instalacji.
Nie trafia do zwyklego kanalu produkcyjnego, GitHub Pages ani katalogu
wtyczek. Pakiet ma nazwe `arkmail_1_30_25_debug_1.zip`.

## Model dziennika

- Dziennik istnieje tylko w pamieci procesu strony.
- Zdarzenie powstaje juz po redukcji do zamknietej bialej listy pol.
- Rejestrator nie przyjmuje surowych linii, naglowkow, tresci, filtrow,
  wartosci formularzy, nazw kontaktow, bledow ani obiektow stanu.
- Dozwolone sa: kolejny numer, czas wzgledny, kategoria, akcja, wynik,
  tymczasowe numery operacji i sesji, numery listow i stron, konteksty,
  liczniki, dlugosci, obecnosc pol oraz ustalone kody stanu i przyczyny.
- Nieznane pola i wartosci sa pomijane. Nie ma zapisu awaryjnego surowej
  wartosci ani komunikatu bledu.
- Kazda zaobserwowana linia konsoli tworzy zdarzenie przed decyzja o
  tlumieniu. Dziennik zawiera typ, bezpieczna klasyfikacje, dlugosc, stan
  sesji, pochodzenie wlasne i decyzje o tlumieniu, ale nigdy tekst linii.
- Podglad jest wylacznie na ekranie. Nie ma eksportu, kopiowania do pliku,
  zapisu w storage, localStorage, IndexedDB, konsoli przegladarki, sieci,
  telemetrii ani logach CI.
- Bufor ma jawny limit. Po jego osiagnieciu nowe zdarzenia sa odrzucane,
  a podglad pokazuje liczbe odrzucen. Nie ma cichego usuwania starszych
  zdarzen.
- Reczne wyczyszczenie, unload i destroy usuwa zdarzenia oraz liczniki.
  Odswiezenie lub zamkniecie strony usuwa cala pamiec ulotna.

## Punkty pomiaru

Rejestrowane sa transport i kazda linia, sesje, pager, blokady, kolejki,
wlasne echo, komendy jako kategorie, skrzynki, listingi, odswiezanie,
paginacja, konteksty numerow, odczyt i obecnosc Od/Do/DW/tematu/tresci,
archiwum, indeksacja, scalanie, kontakty, grupy, aliasy, import, eksport,
filtry i mapowanie wierszy, odpowiedzi, cytowanie, przekazywanie, edytor,
wersje robocze, wysylka oraz cykl zycia polaczenia i pluginu.

Wynik operacji moze byc oznaczony jako start, sukces, blad, odrzucenie,
anulowanie, limit czasu lub zakonczenie. Nie zawiera surowego opisu bledu.

## Kontrola przed wydaniem

1. Nowe testy pada na niezmienionym 1.30.25 lokalnie; CI nie sluzy do RED.
2. Testy i implementacja trafiaja razem na galaz diagnostyczna.
3. Testy uzywaja syntetycznych wartosci kontrolnych we wszystkich wejsciach
   i sprawdzaja ich nieobecnosc w podgladzie.
4. Kontrole obejmuja brak storage/sieci/konsoli, czyszczenie, destroy,
   przepelnienie, cykl zycia UI, brak zmiany komend i gagowania.
5. Pelny zestaw, typowanie, build, determinizm, higiena i skan danych
   wrazliwych musi byc zielony przed commitem.
6. CI galezi nie moze wykonywac deploy na GitHub Pages.
7. Release wstepny i jego ZIP sa weryfikowane przez API oraz bajtowo.

## Proba live

Przed logowaniem przygotowywany jest jeden kontrolowany, nietrwaly kontekst
Chromium i syntetyczna proba scenariusza bez gry. Nie powstaja storage state,
HAR, trace, wideo, screenshoty, zrzuty DOM ani surowe logi. Porownania pol
Od/Do/DW/tematu/tresci zachodza w pamieci; wynik to tylko zgodne/niezgodne.

Po pelnym przygotowaniu praca zatrzymuje sie przed danymi dostepu. Login i
haslo moga wystapic wylacznie w prywatnej rozmowie. Nie sa zapisywane w
plikach, skryptach, zmiennych srodowiskowych, historii polecen, profilu,
ciasteczkach, repo, dokumentacji, pamieci projektu ani artefaktach.

Proba obejmuje jedna sesje, jedno logowanie i jedna postac. Bez rownoleglych
kart, reconnect, proxy i zmiany srodowiska po zalogowaniu. Listy testowe
wolno wyslac tylko do wlasnej postaci. Nie wolno wysylac listow do innych
osob ani kasowac istniejacych listow. Kasowac wolno tylko dane utworzone
podczas proby. Do DW sluza istniejace listy z DW. Kontakty i grupy mozna
zmieniac lub usuwac tylko wtedy, gdy utworzono je podczas proby.

Przy zawieszeniu scenariusz zatrzymuje sie; dozwolone jest jedno
kontrolowane q albo x, potem ewentualnie Wyczysc wszystkie dane. Bez ruchu
postaci do poczty. Ostatnia komenda jest jednokrotne `zakoncz`, po testach i
sprzataniu. Krytyczna awaria dopuszcza ponowne logowanie wylacznie po to, aby
natychmiast wpisac `zakoncz`.

## Wyniki lokalne

Dowody RED wykonano lokalnie na starym kodzie:

- biala lista kategorii i akcji: RED 10 testow, 9 pass, 1 fail; po poprawce
  GREEN 10/10;
- integracja cyklu zycia i efektow ubocznych: RED 2 testy, 0 pass, 2 fail;
  po przywroceniu implementacji GREEN 10/10;
- prerelease: RED 19 testow, 14 pass, 5 fail; po poprawkach GREEN 21/21;
- pierwszy pelny kandydat wykazal jedno bledne zalozenie testu dymnego:
  produkcyjny dist ma zachowac 1.30.25, zamiast przejmowac numer debug.
  Po zmianie oczekiwania na wersje produkcyjnego ZIP-a test pliku przeszedl
  2/2.

Koncowa kompletna kontrola objela 208/208 plikow: 1408 testow, 1407 pass,
0 fail, 0 cancelled i 1 skipped. Pominiety test dotyczy komunikatu commita
pobieranego z CI; zostal dodatkowo uruchomiony z docelowym komunikatem i
przeszedl 3/3. Kazdy plik wykonano w calosci i sekwencyjnie. Zbiorcze proby
z chwilowymi bledami dostepu do plikow nie zostaly uznane za dowod GREEN.

Typowanie `tsc --noEmit` przeszlo bez bledow. Higiena repo przeszla 4/4,
a dodatkowy skan 24 zmienionych sciezek nie wykazal wzorcow sekretow.
Dokument i komunikat commita sa ASCII. Build produkcyjny nadal wybiera
wylacznie `arkmail_1_30_25.zip`; diagnostyczny ZIP jest pomijany.

Pakiet `arkmail_1_30_25_debug_1.zip` ma 445879 bajtow i SHA-256
`86a3aaf42c0fe2d59122529e413c4044c8093ede562619387da06e615f00bd47`.
Zawiera wylacznie `index.ts` i `plugin.json` w wersji `1.30.25-debug.1`.

Diagnostyka sama w sobie nie potwierdza przyczyny bledow zgloszonych w live.
Wyniki CI, wydania i prob przegladarkowych sa raportowane dopiero po ich
rzeczywistym wykonaniu.
