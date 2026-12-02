tunespy genre lists

Every .txt file in this folder becomes a selectable genre.
The file name becomes the genre name:
  post-hardcore.txt -> Post-Hardcore
  hello.txt -> Hello

Put one artist per line. Blank lines and lines beginning with # are ignored.

Example: hello.txt
  # My own genre
  Artist One
  Artist Two

To add a genre, create a new .txt file in this folder. The site discovers .txt files from this public GitHub folder automatically. You do not need to edit JavaScript or the genre manifest.

The genres.json file is a fallback file list for times when GitHub's directory listing API is unavailable. Add new filenames to it as a backup.

Normal runs search for the artists in the selected file. All combines all genre files. Hits only uses Apple's Australian Top 100, restricted to artists listed in the selected genre file.