tunespy genre lists

Each .txt file in this folder becomes a selectable genre.
The filename becomes the visible genre name:
  post-hardcore.txt -> Post-Hardcore
  hello.txt -> Hello

Put one artist per line. Blank lines and lines starting with # are ignored.

Example: hello.txt
  # My own genre
  Artist One
  Artist Two

The site discovers .txt files in this folder through GitHub's public Contents API.
No JavaScript edits or genre manifest edits are needed when adding another .txt file.

The optional genres.json file is only a fallback list if GitHub's directory listing is temporarily unavailable.
When adding a new genre, add its filename to genres.json as well if you want it to appear during that fallback.

For normal runs, tunespy searches only the artist names in the selected list.
In All mode it combines all genre files. Hits only uses Apple's Australian Top 100 and intersects it with the selected artist list.
