from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
from urllib.parse import urljoin

from fastapi.testclient import TestClient
import pytest

from oxtagger.data import InvalidBook
from oxtagger.keys import main as keys
from fixture_book import ADDRESS, READER, TOKEN, fixture_book, put
from oxtagger.server import SESSION_SECONDS, create_app

HEADERS = {'Authorization': f'Bearer {TOKEN}'}


def remember(client, token=TOKEN):
    headers = {'Authorization': f'Bearer {token}', 'X-0xtagger-Session': 'create'}
    response = client.post('/tags/session', headers=headers)
    assert response.status_code == 200
    cookie = response.headers['set-cookie'].lower()
    assert 'secure' in cookie and 'httponly' in cookie and 'samesite=strict' in cookie
    assert 'domain=' not in cookie and 'path=' not in cookie
    assert f'max-age={SESSION_SECONDS}' in cookie
    assert response.headers['cache-control'] == 'no-store'
    assert token not in response.headers['set-cookie'] + response.text
    return {'X-0xtagger-Session': response.json()['handle']}


def test_remembered_book_requires_both_parts_and_keeps_the_key_role(tmp_path):
    path = tmp_path / 'tags.sqlite3'
    client = TestClient(fixture_book(path), base_url='https://book.example')
    for headers in [{}, HEADERS, {'X-0xtagger-Session': 'create', 'Authorization': 'Bearer ' + 'x'*43},
                    {**HEADERS, 'X-0xtagger-Session': 'create', 'Sec-Fetch-Site': 'cross-site'}]:
        answer = client.post('/tags/session', headers=headers)
        assert answer.status_code == 401 and 'set-cookie' not in answer.headers
    reader = remember(client, READER)
    writer = remember(client)
    assert reader != writer
    assert all(value.encode() not in path.read_bytes() for value in client.cookies.values())
    fresh = TestClient(create_app(path), base_url='https://book.example')
    assert fresh.get('/tags', headers=writer).status_code == 401
    for headers in [{}, {**writer, 'Sec-Fetch-Site': 'same-site'}, {**writer, 'Authorization': 'Bearer invalid'}]:
        assert client.get('/tags', headers=headers).status_code == 401
    assert client.post('/tags/session', headers=writer).status_code == 401
    assert client.delete('/tags/session').status_code == 401
    fresh.cookies.update(client.cookies)
    for auth, role in [(reader, 'reader'), (writer, 'writer')]:
        snapshot = fresh.get('/tags', headers=auth)
        assert snapshot.headers['X-0xtagger-Role'] == role
        assert fresh.get('/tags', headers={**auth, 'If-None-Match': snapshot.headers['etag']}).status_code == 304
    assert fresh.put('/tags', headers=reader, json={'changes': []}).status_code == 403
    assert fresh.post('/tags', headers=reader, json={'additions': []}).status_code == 403
    assert fresh.put('/tags', headers=writer, json={'changes': []}).status_code == 200
    # Locking this session also invalidates its previous cookie on the server.
    assert fresh.delete('/tags/session', headers=writer).status_code == 204
    assert client.get('/tags', headers=writer).status_code == 401
    assert client.get('/tags', headers=reader).status_code == 200
    assert client.get('/tags', headers=HEADERS).status_code == 200


def test_remembered_book_obeys_expiry_and_key_revocation(tmp_path, monkeypatch):
    from oxtagger import server
    client = TestClient(fixture_book(tmp_path / 'tags.sqlite3'), base_url='https://book.example')
    old = remember(client)
    keys(['--data-dir', str(tmp_path), 'revoke', 'writer'])
    keys(['--data-dir', str(tmp_path), 'create', 'writer', '--role', 'writer'])
    assert client.get('/tags', headers=old).status_code == 401
    session = remember(client, READER)
    now = server.time()
    monkeypatch.setattr(server, 'time', lambda: now + SESSION_SECONDS - 2)
    assert client.get('/tags', headers=session).status_code == 200
    monkeypatch.setattr(server, 'time', lambda: now + SESSION_SECONDS)
    assert client.get('/tags', headers=session).status_code == 401


def test_live_key_lifecycle_and_write_roles(tmp_path, capsys):
    path = tmp_path / 'tags.sqlite3'
    client = TestClient(create_app(path))
    def manage(*args):
        keys(['--data-dir', str(tmp_path), *args])
        return capsys.readouterr().out.strip()
    reader = manage('create', 'claw', '--role', 'reader')
    writer = manage('create', 'extension', '--role', 'writer')
    assert reader != writer
    assert all(re.fullmatch(r'[A-Za-z0-9_-]{43}', key) for key in [reader, writer])
    assert manage('list').splitlines() == ['claw\treader', 'extension\twriter']
    assert all(key.encode() not in path.read_bytes() for key in [reader, writer])
    with pytest.raises(SystemExit):
        manage('create', 'claw', '--role', 'writer')
    identity = {'X-Forwarded-User': 'owner', 'Origin': 'https://book.example'}
    headers = dict(identity, Authorization=f'Bearer {reader}')
    write = {'changes': [{'address': ADDRESS, 'scope': 'global', 'tags': ['Scoped'], 'version': None}]}
    routes = [('put', '/tags', write), ('post', '/tags', {'additions': [addition(tags=['Scoped'])]})]
    for method, route, body in routes:
        call = getattr(client, method)
        assert call(route, headers=identity, json=body).status_code == 401
        assert call(route, headers=headers, json=body).status_code == 403
    snapshot = client.get('/tags', headers=headers)
    assert snapshot.headers['X-0xtagger-Role'] == 'reader' and snapshot.json() == {'records': []}
    owner = {'Authorization': f'Bearer {writer}'}
    assert client.put('/tags', headers=owner, json=write).status_code == 200
    assert client.get('/tags', headers=headers).json()['records'][0]['tags'] == ['Scoped']
    manage('revoke', 'claw')
    assert client.get('/tags', headers=headers).status_code == 401
    assert client.get('/tags', headers=owner).status_code == 200
    assert client.get('/tags', headers=identity).status_code == 401


def test_hosted_ui_ships_its_assets_but_no_private_or_extension_files(tmp_path):
    from oxtagger.server import WEB_ASSETS
    with TestClient(fixture_book(tmp_path / 'tags.sqlite3'), headers=HEADERS) as client:
        page = client.get('/')
        assert page.status_code == 200 and 'book-web.js' in page.text and TOKEN not in page.text
        for asset in WEB_ASSETS:
            assert client.get('/' + asset).status_code == 200, asset
        for path in ['tags.sqlite3', 'token.txt', 'server.py', 'manifest.json', 'background.js', 'records.js', 'book-extension.js', '../server.py']:
            assert client.get('/' + path).status_code == 404, path
    with TestClient(create_app(tmp_path / 'closed.sqlite3')) as nobody:
        assert nobody.get('/').status_code == 200
        assert nobody.get('/tags').status_code == 401
        for asset in WEB_ASSETS:
            assert nobody.get('/' + asset).status_code == 200


def test_installed_app_stays_on_its_book_without_carrying_credentials(tmp_path):
    with TestClient(fixture_book(tmp_path / 'book.sqlite3')) as client:
        page = client.get('/')
        assert 'rel="manifest" href="book.webmanifest"' in page.text
        response = client.get('/book.webmanifest')
        assert response.headers['content-type'].startswith('application/manifest+json')
        manifest = response.json()
        assert TOKEN not in response.text
        for prefix in ['https://book.example/', 'https://book.example:8443/private/book/']:
            base = urljoin(prefix, 'book.webmanifest')
            assert urljoin(base, manifest['start_url']) == prefix
            assert urljoin(base, manifest['scope']) == prefix
            for icon in manifest['icons']:
                assert urljoin(base, icon['src']).startswith(prefix)
                assert client.get('/' + icon['src']).headers['content-type'] == 'image/png'
        assert client.get('/tags').status_code == 401
        assert client.get('/tags', headers=HEADERS).headers['Cache-Control'] == 'no-store'


def test_app_update_check_tracks_public_files_independently_of_the_book(tmp_path, monkeypatch):
    from oxtagger import server
    root = tmp_path / 'ui'
    for name in server.WEB_ASSETS | {'book.html'}:
        copy = root / name
        copy.parent.mkdir(exist_ok=True, parents=True)
        copy.write_bytes((server.WEB_ROOT / name).read_bytes())
    monkeypatch.setattr(server, 'WEB_ROOT', root)
    with TestClient(fixture_book(tmp_path / 'tags.sqlite3')) as client:
        def fingerprint():
            check = client.head('/')
            assert check.status_code == 200 and not check.content
            assert check.headers['cache-control'] == 'no-store' and 'set-cookie' not in check.headers
            page = client.get('/')
            tag = check.headers['etag']
            assert tag == page.headers['etag'] and re.fullmatch(r'"[0-9a-f]{64}"', tag)
            assert f'<meta name="0xtagger-ui" content={tag}>' in page.text
            assets = re.findall(r'(?:src|href)="([^"]+\.(?:js|css))"', page.text)
            assert assets and all(path.startswith(f'ui/{tag[1:-1]}/') for path in assets)
            return tag

        original = fingerprint()
        base = f'/ui/{original[1:-1]}/'
        for name in ['book-web.js', 'book.js', 'book.css', 'stores/server.js', 'editor.css']:
            asset = client.get(base + name)
            assert asset.status_code == 200 and asset.content == (root / name).read_bytes()
        for name in ['tags', 'tags.sqlite3', 'server.py', 'book-extension.js', 'manifest.json']:
            assert client.get(base + name).status_code == 404
        assert put(client, ['Only the book changed']).is_success
        assert fingerprint() == original
        mark = client.get('/tags', headers=HEADERS).headers['etag']
        for name in ['book.html', 'book.css', 'stores/server.js', 'book.webmanifest']:
            file = root / name
            contents = file.read_bytes()
            file.write_bytes(contents + b'\n')
            assert fingerprint() != original
            file.write_bytes(contents)
            assert fingerprint() == original
        # A deployment may replace an asset with the same size and timestamp.
        css = root / 'book.css'
        old = css.stat()
        replacement = root / 'next.css'
        replacement.write_bytes(b' ' * old.st_size)
        os.utime(replacement, ns=(old.st_atime_ns, old.st_mtime_ns))
        replacement.replace(css)
        assert fingerprint() != original
        assert client.get('/tags', headers=HEADERS).headers['etag'] == mark


@pytest.fixture
def book(tmp_path):
    return TestClient(fixture_book(tmp_path / 'book.sqlite3'), headers=HEADERS)


def batch(book, changes):
    return book.put('/tags', json={'changes': changes})


def add(book, additions):
    return book.post('/tags', json={'additions': additions})


def addition(address=ADDRESS, scope='eip155:1', tags=None, source='agent'):
    return {'address': address, 'scope': scope,
            'tags': ['Treasury'] if tags is None else tags, 'source': source}


def test_add_creates_and_appends_in_order_without_replacing_the_primary(book):
    first = add(book, [addition(tags=['Yearn Staker', 'Yearn DAO Staker'])])
    assert first.status_code == 200
    created = first.json()['results'][0]
    assert created['created'] is True
    assert created['added_tags'] == ['Yearn Staker', 'Yearn DAO Staker']
    assert created['record']['source'] == 'agent'

    second = add(book, [addition(tags=['yearn staker', 'Voter', 'voter'])])
    assert second.status_code == 200
    result = second.json()['results'][0]
    assert result['created'] is False
    assert result['added_tags'] == ['Voter']
    assert result['already_present_tags'] == ['yearn staker', 'voter']
    assert result['record']['tags'] == ['Yearn Staker', 'Yearn DAO Staker', 'Voter']
    assert result['record']['source'] == 'agent'


def test_add_preserves_an_existing_empty_source_and_a_duplicate_is_a_no_op(book):
    original = put(book, ['Mine']).json()['records'][0]
    added = add(book, [addition(scope='global', tags=['Agent alias'])]).json()['results'][0]
    assert added['record']['tags'] == ['Mine', 'Agent alias']
    assert 'source' not in added['record']
    mark = book.get('/tags').headers['etag']
    repeat = add(book, [addition(scope='global', tags=['agent ALIAS'])]).json()['results'][0]
    assert repeat['added_tags'] == []
    assert repeat['already_present_tags'] == ['agent ALIAS']
    assert repeat['record']['version'] == added['record']['version']
    assert book.get('/tags').headers['etag'] == mark
    assert original['version'] != added['record']['version']


def test_add_capacity_names_every_offender_and_rolls_back_the_whole_batch(book):
    other = '0x' + 'cd' * 20
    put(book, [f'Name {i}' for i in range(31)], scope='eip155:1')
    mark = book.get('/tags').headers['etag']
    refused = add(book, [addition(tags=['New A', 'New B']), addition(other, tags=['Payroll'])])
    assert refused.status_code == 409
    assert refused.json()['code'] == 'tag_limit'
    assert refused.json()['at_capacity'] == [
        {'address': ADDRESS, 'scope': 'eip155:1', 'limit': 32, 'available': 1,
         'requested_new': 2, 'not_added_tags': ['New A', 'New B'],
         'already_present_tags': []}]
    assert book.get('/tags').headers['etag'] == mark
    assert len(book.get('/tags').json()['records']) == 1


def test_a_capacity_result_separates_existing_tags_from_omitted_ones(book):
    put(book, [f'Name {i}' for i in range(31)], scope='eip155:1')
    refused = add(book, [addition(tags=['name 0', 'New A', 'New B'])])
    assert refused.status_code == 409
    entry = refused.json()['at_capacity'][0]
    assert entry['already_present_tags'] == ['name 0']
    assert entry['not_added_tags'] == ['New A', 'New B']
    assert book.get('/tags').json()['records'][0]['tags'] == [f'Name {i}' for i in range(31)]


def test_add_creates_a_chain_record_beside_a_global_name(book):
    put(book, ['Global name'])
    result = add(book, [addition(tags=['Chain role'])]).json()['results'][0]
    assert result['created'] is True
    records = book.get('/tags').json()['records']
    assert {(row['scope'], row['tags'][0]) for row in records} == {
        ('global', 'Global name'), ('eip155:1', 'Chain role')}


def test_two_simultaneous_additions_keep_both_labels(book):
    put(book, ['Primary'], scope='eip155:1')
    with ThreadPoolExecutor(2) as executor:
        answers = list(executor.map(lambda tag: add(book, [addition(tags=[tag])]), ['A', 'B']))
    assert [answer.status_code for answer in answers] == [200, 200]
    assert set(book.get('/tags').json()['records'][0]['tags']) == {'Primary', 'A', 'B'}
    assert book.get('/tags').json()['records'][0]['tags'][0] == 'Primary'


def test_add_rejects_invalid_and_repeated_address_scope_items(book):
    for tags in [[], [''], ['bad\nname'], ['x' * 81]]:
        assert add(book, [addition(tags=tags)]).status_code == 422
    assert add(book, [addition(), addition(tags=['Second'])]).status_code == 422
    assert book.get('/tags').json()['records'] == []


def test_a_file_lands_whole_or_not_at_all(book):
    other = '0x' + 'cd' * 20
    answer = batch(book, [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Treasury'], 'version': None},
        {'address': other, 'scope': 'eip155:8453', 'tags': ['Payroll'], 'version': None},
    ])
    assert answer.status_code == 200
    saved = answer.json()['records']
    assert [item['tags'] for item in saved] == [['Treasury'], ['Payroll']]
    assert len(book.get('/tags').json()['records']) == 2

    # One stale version in the batch, and nothing in it is written.
    refused = batch(book, [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Renamed'], 'version': saved[0]['version']},
        {'address': other, 'scope': 'eip155:8453', 'tags': ['Renamed too'], 'version': 'stale'},
    ])
    assert refused.status_code == 409
    assert refused.json()['conflicts'] == [{'address': other, 'scope': 'eip155:8453', 'current': saved[1]}]
    assert sorted(item['tags'][0] for item in book.get('/tags').json()['records']) == ['Payroll', 'Treasury']
    assert batch(book, [{'address': ADDRESS, 'scope': 'global', 'tags': ['Twice'], 'version': None},
                        {'address': ADDRESS, 'scope': 'global', 'tags': ['Again'], 'version': None}]).status_code == 422


def test_a_book_that_has_not_changed_is_not_sent_again(book):
    first = book.get('/tags')
    mark = first.headers['ETag']
    assert mark and first.json() == {'records': []}
    again = book.get('/tags', headers={'If-None-Match': mark})
    assert again.status_code == 304 and again.content == b'' and again.headers['ETag'] == mark

    saved = put(book, ['Treasury']).json()['records'][0]
    changed = book.get('/tags', headers={'If-None-Match': mark})
    assert changed.status_code == 200 and changed.json()['records'] == [saved]
    assert changed.headers['ETag'] != mark
    assert book.get('/tags', headers={'If-None-Match': changed.headers['ETag']}).status_code == 304

    # A deletion changes the book even though it leaves nothing behind.
    put(book, [], saved['version'])
    assert book.get('/tags', headers={'If-None-Match': changed.headers['ETag']}).status_code == 200


def test_every_operation_requires_token(tmp_path):
    with TestClient(fixture_book(tmp_path / 'book.sqlite3')) as client:
        for headers in [{}, {'Authorization': 'Bearer wrong'}, {'Authorization': 'Basic nope'}]:
            assert client.get('/tags', headers=headers).status_code == 401
            assert client.put('/tags', json={'changes': []}, headers=headers).status_code == 401
        assert client.get('/tags', headers=HEADERS).json() == {'records': []}


def test_ranking_scope_deletion_and_conflicts(book):
    global_record = put(book, [' Treasury ', 'Operations']).json()['records'][0]
    assert global_record['tags'] == ['Treasury', 'Operations']
    assert global_record['address'] == ADDRESS
    network = put(book, ['Base Treasury'], scope='eip155:8453').json()['records'][0]
    assert len(book.get('/tags').json()['records']) == 2
    assert put(book, ['stale']).status_code == 409
    changed = put(book, ['Operations', 'Treasury'], global_record['version']).json()['records'][0]
    assert changed['version'] != global_record['version']
    stale = put(book, [], global_record['version'])
    assert stale.status_code == 409 and stale.json()['conflicts'][0]['current'] == changed
    assert put(book, [], network['version'], 'eip155:8453').json() == {'records': [None]}
    assert book.get('/tags').json()['records'] == [changed]
    assert put(book, [], changed['version']).json() == {'records': [None]}
    assert book.get('/tags').json() == {'records': []}


@pytest.mark.parametrize('tags', [[''], ['a', ' A '], ['x' * 81], ['a\ninside'], ['x'] * 33, [None]])
def test_invalid_lists_do_not_change_book(book, tags):
    assert put(book, tags).status_code == 422
    assert book.get('/tags').json() == {'records': []}


@pytest.mark.parametrize('scope,address', [('eip155:0', ADDRESS), ('eip155:01', ADDRESS), ('other', ADDRESS), ('global', '0x1234'), ('global', ADDRESS + 'a')])
def test_invalid_identity_is_rejected(book, scope, address):
    assert put(book, ['Name'], scope=scope, address=address).status_code == 422


def test_concurrent_edits_have_one_winner(book):
    original = put(book, ['First']).json()['records'][0]
    with ThreadPoolExecutor(2) as executor:
        results = list(executor.map(lambda name: put(book, [name], original['version']), ['One', 'Two']))
    assert sorted(response.status_code for response in results) == [200, 409]
    winner = next(response.json()['records'][0] for response in results if response.status_code == 200)
    assert book.get('/tags').json()['records'] == [winner]


def test_write_requires_an_explicit_conflict_token(book):
    assert batch(book, [{'address': ADDRESS, 'scope': 'global', 'tags': ['Name']}]).status_code == 422
    assert book.get('/tags').json() == {'records': []}


def test_restart_and_independent_installations(tmp_path):
    local_path, remote_path = tmp_path / 'local.sqlite3', tmp_path / 'remote.sqlite3'
    local = TestClient(fixture_book(local_path), headers=HEADERS)
    saved = put(local, ['Local only']).json()['records'][0]
    remote = TestClient(fixture_book(remote_path), headers=HEADERS)
    assert remote.get('/tags').json() == {'records': []}
    put(remote, ['Remote only'])
    for _ in range(3):
        remote.get('/tags'); local.get('/tags')
    assert local.get('/tags').json()['records'] == [saved]
    assert TestClient(fixture_book(local_path), headers=HEADERS).get('/tags').json()['records'] == [saved]


def test_a_source_is_settled_when_a_record_is_created(book):
    """Where a record came from is history, so a later write never rewrites it."""
    first = put(book, ['Treasury'], source='safe:address-book').json()['records'][0]
    assert first['source'] == 'safe:address-book'

    second = put(book, ['Our treasury'], version=first['version'], source='etherscan:page')
    assert second.json()['records'][0]['source'] == 'safe:address-book'
    assert book.get('/tags').json()['records'][0]['source'] == 'safe:address-book'


def test_invalid_stored_tags_block_reads_and_atomic_writes(book, tmp_path):
    import sqlite3
    from contextlib import closing

    put(book, ['Fine'])
    damaged = json.dumps(['x' * 120])
    with closing(sqlite3.connect(tmp_path / 'book.sqlite3')) as db:
        with db:
            db.execute('UPDATE tags SET tags_json = ?', (damaged,))
        assert book.get('/tags').status_code == 500
        result = add(book, [addition(address='0x' + 'cd' * 20), addition(scope='global')])
        assert result.status_code == 500
        assert db.execute('SELECT tags_json FROM tags').fetchall() == [(damaged,)]


def test_a_record_without_a_source_does_not_acquire_one_on_edit(book):
    """A later writer cannot retroactively claim creation of a hand-made row."""
    plain = put(book, ['Treasury']).json()['records'][0]
    assert 'source' not in plain

    named = put(book, ['Treasury'], version=plain['version'], source='safe:page')
    assert 'source' not in named.json()['records'][0]
    assert 'source' not in book.get('/tags').json()['records'][0]


def test_a_record_composed_by_hand_carries_no_source(book):
    assert 'source' not in put(book, ['Treasury']).json()['records'][0]


def test_a_source_a_record_cannot_carry_is_refused(book):
    assert put(book, ['Treasury'], source='evil.example').status_code == 422


@pytest.mark.parametrize('source', ['styfi:page', 'arkham:api', 'agent'])
@pytest.mark.parametrize('method', ['put', 'post'])
def test_source_survives_writes_and_reads(book, source, method):
    entry = addition(source=source)
    answer = batch(book, [entry | {'version': None}]) if method == 'put' else add(book, [entry])
    assert answer.status_code == 200
    assert book.get('/tags').json()['records'][0]['source'] == source


def test_a_batch_carrying_nothing_moves_no_revision(book):
    put(book, ['Treasury'])
    mark = book.get('/tags').headers['etag']
    assert batch(book, []).status_code == 200
    assert book.get('/tags').headers['etag'] == mark


def test_unrecognized_database_is_left_untouched(tmp_path):
    import sqlite3
    from contextlib import closing

    path = tmp_path / 'unrelated.sqlite3'
    with closing(sqlite3.connect(path)) as db:
        db.execute('CREATE TABLE other (value TEXT)')
        with pytest.raises(sqlite3.DatabaseError):
            create_app(path)
        assert db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() == [('other',)]


def test_a_name_on_every_network_refuses_an_import_meant_to_be_new(book):
    """A name added elsewhere after a review opened must not be shadowed by it.

    Only the book can check this without a race: the browser's copy of it can
    already be out of date by the moment the batch arrives.
    """
    covering = put(book, ['Everywhere']).json()['records'][0]

    refused = batch(book, [{'address': ADDRESS, 'scope': 'eip155:8453',
                            'tags': ['Base treasury'], 'version': None, 'only_if_unnamed': True}])
    assert refused.status_code == 409
    assert refused.json()['conflicts'][0]['current']['version'] == covering['version']
    assert len(book.get('/tags').json()['records']) == 1

    # Copying a book is not an import, so it is free to carry both rows.
    allowed = batch(book, [{'address': ADDRESS, 'scope': 'eip155:8453',
                            'tags': ['Base treasury'], 'version': None}])
    assert allowed.status_code == 200
    assert len(book.get('/tags').json()['records']) == 2


def test_an_import_meant_to_be_new_still_lands_where_nothing_names_it(book):
    other = '0x' + 'cd' * 20
    answer = batch(book, [{'address': other, 'scope': 'eip155:8453',
                           'tags': ['Payroll'], 'version': None, 'only_if_unnamed': True}])
    assert answer.status_code == 200
    assert answer.json()['records'][0]['tags'] == ['Payroll']


def test_description_is_sparse_scoped_and_preserved_by_name_writes(book):
    scope = 'eip155:1'
    saved = put(book, ['Wallet'], scope=scope, description='  Funding link\r\nAttribution tentative.  ').json()['records'][0]
    assert saved['description'] == 'Funding link\nAttribution tentative.'
    global_record = put(book, ['Token']).json()['records'][0]
    assert 'description' not in global_record
    renamed = put(book, ['Renamed'], saved['version'], scope).json()['records'][0]
    assert renamed['description'] == saved['description']
    appended = add(book, [addition(scope='eip155:1', tags=['Alias'])]).json()['results'][0]['record']
    assert appended['description'] == saved['description']
    assert appended['tags'] == ['Renamed', 'Alias']
    stale = put(book, appended['tags'], saved['version'], scope, description='Stale')
    assert stale.status_code == 409
    assert stale.json()['conflicts'][0]['current']['description'] == saved['description']
    cleared = batch(book, [{'address': ADDRESS, 'scope': 'eip155:1', 'tags': appended['tags'],
                           'version': appended['version'], 'description': ''}]).json()['records'][0]
    assert 'description' not in cleared
    assert len(book.get('/tags').json()['records']) == 2
    assert put(book, [], cleared['version'], scope).json() == {'records': [None]}


@pytest.mark.parametrize('description', [None, 42, 'x' * 1025, 'bad\x00text', 'bad\ud800text'])
def test_invalid_description_rejects_the_entire_batch(book, description):
    changes = [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['First'], 'version': None},
        {'address': '0x' + 'cd' * 20, 'scope': 'global', 'tags': ['Second'], 'version': None,
         'description': description},
    ]
    result = book.put('/tags', content=json.dumps({'changes': changes}), headers={'Content-Type': 'application/json'})
    assert result.status_code == 422
    assert book.get('/tags').json()['records'] == []


def test_description_limit_counts_unicode_characters_and_survives_restart(tmp_path):
    database = tmp_path / 'book.sqlite3'
    with TestClient(fixture_book(database), headers=HEADERS) as client:
        saved = put(client, ['Wallet'], description='😀' * 1024)
        assert saved.status_code == 200
    with TestClient(fixture_book(database), headers=HEADERS) as client:
        assert client.get('/tags').json()['records'][0]['description'] == '😀' * 1024


# The same cases tests/tags.test.js reads, so the server and the extension
# cannot come to disagree about which tag lists a book may hold.
@pytest.mark.parametrize('case', json.loads(
    (__import__('pathlib').Path(__file__).parent / 'fixtures/tags.json').read_text(encoding='utf-8')),
    ids=lambda case: case['name'])
def test_tag_rules_match_the_extension(tmp_path, case):
    with TestClient(fixture_book(tmp_path / 'book.sqlite3')) as client:
        reply = put(client, case['tags'])
        if case['stored'] is None:
            assert reply.status_code == 422
        else:
            assert reply.status_code == 200
            assert (reply.json()['records'][0] or {'tags': []})['tags'] == case['stored']


@pytest.mark.parametrize('case', json.loads(
    (__import__('pathlib').Path(__file__).parent / 'fixtures/sources.json').read_text(encoding='utf-8')),
    ids=lambda case: repr(case['source']))
def test_source_rules_match_the_extension(book, case):
    reply = put(book, ['Treasury'], source=case['source'])
    assert reply.status_code == (200 if case['valid'] else 422)
    if case['valid']:
        assert reply.json()['records'][0]['source'] == case['source']


def test_a_recreated_book_never_answers_an_old_mark_as_unchanged(tmp_path):
    path = tmp_path / 'book.sqlite3'
    with TestClient(fixture_book(path), headers=HEADERS) as first:
        put(first, ['Treasury'])
        mark = first.get('/tags').headers['etag']
    with TestClient(fixture_book(path), headers=HEADERS) as restarted:
        assert restarted.get('/tags', headers={'If-None-Match': mark}).status_code == 304
    path.unlink()
    with TestClient(fixture_book(path), headers=HEADERS) as recreated:
        put(recreated, ['Someone else'])
        answer = recreated.get('/tags', headers={'If-None-Match': mark})
        assert answer.status_code == 200 and answer.json()['records'][0]['tags'] == ['Someone else']


def test_restore_cannot_reuse_a_later_mark(tmp_path):
    import sqlite3
    from contextlib import closing
    path = tmp_path / 'book.sqlite3'
    backup = tmp_path / 'backup.sqlite3'
    with TestClient(fixture_book(path), headers=HEADERS) as client:
        with closing(sqlite3.connect(path)) as source, closing(sqlite3.connect(backup)) as target:
            source.backup(target)
        put(client, ['Original'])
        original = client.get('/tags').headers['etag']
    with closing(sqlite3.connect(backup)) as source, closing(sqlite3.connect(path)) as target:
        source.backup(target)
    with TestClient(create_app(path), headers=HEADERS) as restored:
        put(restored, ['After restore'])
        response = restored.get('/tags', headers={'If-None-Match': original})
        assert response.status_code == 200
        assert response.json()['records'][0]['tags'] == ['After restore']
        assert response.headers['etag'] != original


@pytest.mark.parametrize("change", ["DELETE FROM book", "INSERT INTO book SELECT * FROM book", "UPDATE book SET id = ''"])
def test_a_missing_or_ambiguous_snapshot_is_refused(tmp_path, change):
    import sqlite3
    from contextlib import closing

    path = tmp_path / 'book.sqlite3'
    create_app(path)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(change)
    with pytest.raises(InvalidBook):
        create_app(path)
