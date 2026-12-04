from concurrent.futures import ThreadPoolExecutor
import json

from fastapi.testclient import TestClient
import pytest

from server import create_app, load_token

ADDRESS = '0x' + 'ab' * 20
TOKEN = 'test-only-token'
HEADERS = {'Authorization': f'Bearer {TOKEN}'}


def test_proxy_identity_is_explicit_and_only_trusted_from_loopback(tmp_path):
    identity = {'Tailscale-User-Login': 'me@example.com'}
    with TestClient(create_app(tmp_path / 'key.sqlite3', TOKEN), client=('127.0.0.1', 1234)) as client:
        assert client.get('/tags', headers=identity).status_code == 401
    app = create_app(tmp_path / 'proxy.sqlite3', TOKEN,
                     tailscale_login='me@example.com', public_url='https://electro.example/0xtagger/')
    with TestClient(app, base_url='https://electro.example', client=('127.0.0.1', 1234)) as client:
        assert client.get('/tags', headers=identity).status_code == 200
        assert client.get('/tags').status_code == 401
        assert client.get('/tags', headers={'Tailscale-User-Login': 'someone@example.com'}).status_code == 401
        assert client.get('/tags', headers=HEADERS).status_code == 200
    with TestClient(app, base_url='https://electro.example', client=('100.64.0.2', 1234)) as client:
        assert client.get('/tags', headers=identity).status_code == 401
    # A page that points its own hostname at loopback can send the header, but
    # the browser names that page's host, not this book's.
    with TestClient(app, base_url='https://electro.example', client=('127.0.0.1', 1234)) as client:
        for host in ['attacker.example', 'attacker.example:8712', 'electro.example.attacker.example', '']:
            assert client.get('/tags', headers={**identity, 'Host': host}).status_code == 401
        for host in ['electro.example', '127.0.0.1:8712', 'localhost:8712', '[::1]:8712']:
            assert client.get('/tags', headers={**identity, 'Host': host}).status_code == 200
        assert client.get('/tags', headers={**HEADERS, 'Host': 'attacker.example'}).status_code == 200


def test_proxy_writes_require_the_browser_origin_and_keys_still_work(tmp_path):
    app = create_app(tmp_path / 'book.sqlite3', TOKEN,
                     tailscale_login='me@example.com', public_url='https://electro.example/0xtagger/')
    identity = {'Tailscale-User-Login': 'me@example.com'}
    with TestClient(app, base_url='https://electro.example', client=('127.0.0.1', 1234)) as client:
        for origin in [None, 'null', 'https://other.example']:
            headers = identity | ({'Origin': origin} if origin else {})
            assert client.put(f'/tags/global/{ADDRESS}', headers=headers, json={'tags': ['Unwanted']}).status_code == 403
            assert client.post('/tags', headers=headers, json={'additions': [
                addition(tags=['Unwanted'])]}).status_code == 403
        assert client.get('/tags', headers=identity).json()['records'] == []
        saved = client.put(f'/tags/global/{ADDRESS}', headers=identity | {'Origin': 'https://electro.example'},
                           json={'tags': ['Mine'], 'version': None})
        assert saved.status_code == 200
        assert client.put(f'/tags/global/{ADDRESS}', headers=HEADERS,
                          json={'tags': ['From the extension'], 'version': saved.json()['record']['version']}).status_code == 200
        assert client.post('/tags', headers=HEADERS,
                           json={'additions': [addition(tags=['From the CLI'])]}).status_code == 200
        preflight = client.options('/tags', headers={'Origin': 'https://other.example',
                                   'Access-Control-Request-Method': 'PUT'})
        assert 'access-control-allow-origin' not in preflight.headers


def test_hosted_ui_ships_its_assets_but_no_private_or_extension_files(tmp_path):
    from server import WEB_ASSETS
    with TestClient(create_app(tmp_path / 'tags.sqlite3', TOKEN), headers=HEADERS) as client:
        page = client.get('/')
        assert page.status_code == 200 and 'book-web.js' in page.text and TOKEN not in page.text
        for asset in WEB_ASSETS:
            assert client.get('/' + asset).status_code == 200, asset
        for path in ['tags.sqlite3', 'token.txt', 'server.py', 'manifest.json', 'background.js', 'book-extension.js', '../server.py']:
            assert client.get('/' + path).status_code == 404, path
    # The checks above carry the key, which is how an unauthenticated asset
    # went unnoticed: a caller with none could read every file the page needs
    # and learn from the reply what was listening.
    with TestClient(create_app(tmp_path / 'closed.sqlite3', TOKEN)) as nobody:
        assert nobody.get('/').status_code == 401
        for asset in WEB_ASSETS:
            assert nobody.get('/' + asset).status_code == 401, asset


def test_proxy_mode_requires_a_loopback_bind_and_explicit_browser_url(tmp_path, monkeypatch):
    import server
    with pytest.raises(ValueError, match='browser-facing'):
        create_app(tmp_path / 'book.sqlite3', TOKEN, tailscale_login='me@example.com')
    for url in ['http://electro.example/', 'https://name:password@electro.example/', 'https://electro.example/#key=secret']:
        with pytest.raises(ValueError, match='browser-facing'):
            create_app(tmp_path / 'book.sqlite3', TOKEN, tailscale_login='me@example.com', public_url=url)
    monkeypatch.setattr('sys.argv', ['0xtagger', '--host', '0.0.0.0', '--tailscale-login', 'me@example.com'])
    with pytest.raises(SystemExit):
        server.main()


@pytest.fixture
def book(tmp_path):
    return TestClient(create_app(tmp_path / 'book.sqlite3', TOKEN), headers=HEADERS)


def put(book, tags, version=None, scope='global', address=ADDRESS, source=None):
    body = {'tags': tags, 'version': version}
    if source is not None:
        body['source'] = source
    return book.put(f'/tags/{scope}/{address}', json=body)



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
    original = put(book, ['Mine']).json()['record']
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

    saved = put(book, ['Treasury']).json()['record']
    changed = book.get('/tags', headers={'If-None-Match': mark})
    assert changed.status_code == 200 and changed.json()['records'] == [saved]
    assert changed.headers['ETag'] != mark
    assert book.get('/tags', headers={'If-None-Match': changed.headers['ETag']}).status_code == 304

    # A deletion changes the book even though it leaves nothing behind.
    put(book, [], saved['version'])
    assert book.get('/tags', headers={'If-None-Match': changed.headers['ETag']}).status_code == 200


def test_every_operation_requires_token(tmp_path):
    with TestClient(create_app(tmp_path / 'book.sqlite3', TOKEN)) as client:
        for headers in [{}, {'Authorization': 'Bearer wrong'}, {'Authorization': 'Basic nope'}]:
            assert client.get('/tags', headers=headers).status_code == 401
            assert client.put(f'/tags/global/{ADDRESS}', json={'tags': ['Private']}, headers=headers).status_code == 401
        assert client.get('/tags', headers=HEADERS).json() == {'records': []}


def test_ranking_scope_deletion_and_conflicts(book):
    global_record = put(book, [' Treasury ', 'Operations']).json()['record']
    assert global_record['tags'] == ['Treasury', 'Operations']
    assert global_record['address'] == ADDRESS
    network = put(book, ['Base Treasury'], scope='eip155:8453').json()['record']
    assert len(book.get('/tags').json()['records']) == 2
    assert put(book, ['stale']).status_code == 409
    changed = put(book, ['Operations', 'Treasury'], global_record['version']).json()['record']
    assert changed['version'] != global_record['version']
    stale = put(book, [], global_record['version'])
    assert stale.status_code == 409 and stale.json()['current'] == changed
    assert put(book, [], network['version'], 'eip155:8453').json() == {'record': None}
    assert book.get('/tags').json()['records'] == [changed]
    assert put(book, [], changed['version']).json() == {'record': None}
    assert book.get('/tags').json() == {'records': []}


@pytest.mark.parametrize('tags', [[''], ['a', ' A '], ['x' * 81], ['a\ninside'], ['x'] * 33, [None]])
def test_invalid_lists_do_not_change_book(book, tags):
    assert put(book, tags).status_code == 422
    assert book.get('/tags').json() == {'records': []}


@pytest.mark.parametrize('scope,address', [('eip155:0', ADDRESS), ('eip155:01', ADDRESS), ('other', ADDRESS), ('global', '0x1234'), ('global', ADDRESS + 'a')])
def test_invalid_identity_is_rejected(book, scope, address):
    assert put(book, ['Name'], scope=scope, address=address).status_code == 422


def test_concurrent_edits_have_one_winner(book):
    original = put(book, ['First']).json()['record']
    with ThreadPoolExecutor(2) as executor:
        results = list(executor.map(lambda name: put(book, [name], original['version']), ['One', 'Two']))
    assert sorted(response.status_code for response in results) == [200, 409]
    winner = next(response.json()['record'] for response in results if response.status_code == 200)
    assert book.get('/tags').json()['records'] == [winner]


def test_write_requires_an_explicit_conflict_token(book):
    assert book.put(f'/tags/global/{ADDRESS}', json={'tags': ['Name']}).status_code == 422
    assert book.get('/tags').json() == {'records': []}


def test_restart_and_independent_installations(tmp_path):
    local_path, remote_path = tmp_path / 'local.sqlite3', tmp_path / 'remote.sqlite3'
    local = TestClient(create_app(local_path, TOKEN), headers=HEADERS)
    saved = put(local, ['Local only']).json()['record']
    remote = TestClient(create_app(remote_path, TOKEN), headers=HEADERS)
    assert remote.get('/tags').json() == {'records': []}
    put(remote, ['Remote only'])
    for _ in range(3):
        remote.get('/tags'); local.get('/tags')
    assert local.get('/tags').json()['records'] == [saved]
    assert TestClient(create_app(local_path, TOKEN), headers=HEADERS).get('/tags').json()['records'] == [saved]


def test_token_created_once_with_private_file(tmp_path, monkeypatch):
    monkeypatch.delenv('OXTAGGER_TOKEN', raising=False)
    first = load_token(tmp_path)
    assert len(first) >= 32 and load_token(tmp_path) == first
    assert (tmp_path / 'token.txt').stat().st_mode & 0o777 == 0o600


def test_connect_link_carries_the_key_in_the_fragment():
    """The extension reads the key from the fragment, which is never sent to us."""
    from server import connect_link

    link = connect_link("http://127.0.0.1:8712/", "sk-example")
    assert link == "http://127.0.0.1:8712#key=sk-example"
    base, _, fragment = link.partition("#")
    assert "sk-example" not in base, "a key in the path or query would reach the server"
    assert fragment == "key=sk-example"


def test_a_source_is_settled_when_a_record_is_created(book):
    """Where a record came from is history, so a later write never rewrites it."""
    first = put(book, ['Treasury'], source='safe:address-book').json()['record']
    assert first['source'] == 'safe:address-book'

    second = put(book, ['Our treasury'], version=first['version'], source='etherscan:page')
    assert second.json()['record']['source'] == 'safe:address-book'
    assert book.get('/tags').json()['records'][0]['source'] == 'safe:address-book'


def test_an_addition_appends_to_a_record_todays_rules_would_refuse(book, tmp_path):
    """A record's own tags are the book's, not the request's. Rebuilding a
    validated model from them would re-judge a record written under older
    rules and fail the append instead of making it."""
    import sqlite3

    put(book, ['Fine'])
    held = sqlite3.connect(tmp_path / 'book.sqlite3')
    with held:
        held.execute('UPDATE tags SET tags_json = ?', (json.dumps(['x' * 120]),))
    held.close()

    answer = book.post('/tags', json={'additions': [
        {'address': ADDRESS, 'scope': 'global', 'tags': ['Added']}]})
    assert answer.status_code == 200
    assert answer.json()['results'][0]['added_tags'] == ['Added']
    # The stored tag is preserved exactly, not re-validated and not rewritten.
    assert book.get('/tags').json()['records'][0]['tags'] == ['x' * 120, 'Added']


def test_a_record_without_a_source_does_not_acquire_one_on_edit(book):
    """A later writer cannot retroactively claim creation of a hand-made row."""
    plain = put(book, ['Treasury']).json()['record']
    assert 'source' not in plain

    named = put(book, ['Treasury'], version=plain['version'], source='safe:page')
    assert 'source' not in named.json()['record']
    assert 'source' not in book.get('/tags').json()['records'][0]


def test_a_record_composed_by_hand_carries_no_source(book):
    assert 'source' not in put(book, ['Treasury']).json()['record']


def test_a_source_a_record_cannot_carry_is_refused(book):
    assert put(book, ['Treasury'], source='evil.example').status_code == 422


@pytest.mark.parametrize('method', ['put', 'batch', 'add'])
def test_styfi_source_survives_writes_and_reads(book, method):
    entry = {'address': ADDRESS, 'scope': 'global', 'tags': ['treasury.eth'], 'source': 'styfi:page'}
    if method == 'put':
        answer = put(book, entry['tags'], source=entry['source'])
    elif method == 'batch':
        answer = batch(book, [entry | {'version': None}])
    else:
        answer = book.post('/tags', json={'additions': [entry]})
    assert answer.status_code == 200
    record = book.get('/tags').json()['records'][0]
    assert record['tags'] == ['treasury.eth']
    assert record['source'] == 'styfi:page'


def test_arkham_source_survives_a_batch_write(book):
    answer = batch(book, [{'address': ADDRESS, 'scope': 'eip155:1',
                           'tags': ['Gate Hot Wallet'], 'version': None,
                           'only_if_unnamed': True, 'source': 'arkham:api'}])
    assert answer.status_code == 200
    assert book.get('/tags').json()['records'][0]['source'] == 'arkham:api'


def test_an_agent_source_survives_a_batch_write(book):
    answer = batch(book, [{'address': ADDRESS, 'scope': 'eip155:1',
                           'tags': ['Balancer Vault'], 'version': None,
                           'only_if_unnamed': True, 'source': 'agent'}])
    assert answer.status_code == 200
    assert book.get('/tags').json()['records'][0]['source'] == 'agent'


def test_a_batch_carrying_nothing_moves_no_revision(book):
    put(book, ['Treasury'])
    mark = book.get('/tags').headers['etag']
    assert batch(book, []).status_code == 200
    assert book.get('/tags').headers['etag'] == mark


def old_book(tmp_path, extra_column=''):
    import sqlite3
    path = tmp_path / 'old.sqlite3'
    with sqlite3.connect(path) as connection:
        connection.execute(
            'CREATE TABLE tags (address TEXT NOT NULL, scope TEXT NOT NULL, '
            f'tags_json TEXT NOT NULL, version TEXT NOT NULL{extra_column}, PRIMARY KEY (address, scope))'
        )
        connection.execute('INSERT INTO tags (address, scope, tags_json, version) VALUES (?, ?, ?, ?)',
                           (ADDRESS, 'global', '["Keep me"]', 'old'))
    return path


def test_a_book_from_before_descriptions_gains_the_column(tmp_path):
    path = old_book(tmp_path, ', source TEXT')
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as client:
        records = client.get('/tags').json()['records']
        assert records == [{'address': ADDRESS, 'scope': 'global', 'tags': ['Keep me'], 'version': 'old'}]
        saved = client.put(f'/tags/global/{ADDRESS}', json={'tags': ['Keep me'], 'version': 'old', 'description': 'Context'})
        assert saved.json()['record']['description'] == 'Context'


def test_a_book_from_an_older_build_refuses_to_open(tmp_path):
    """Greenfield: a book from before sources is not upgraded, it is named and refused."""
    import sqlite3
    path = old_book(tmp_path)
    with pytest.raises(RuntimeError, match='older 0xtagger'):
        create_app(path, TOKEN)
    with sqlite3.connect(path) as connection:
        assert connection.execute('SELECT tags_json FROM tags').fetchone()[0] == '["Keep me"]'


def test_a_name_on_every_network_refuses_an_import_meant_to_be_new(book):
    """A name added elsewhere after a review opened must not be shadowed by it.

    Only the book can check this without a race: the browser's copy of it can
    already be out of date by the moment the batch arrives.
    """
    covering = put(book, ['Everywhere']).json()['record']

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
    path = f'/tags/eip155:1/{ADDRESS}'
    saved = book.put(path, json={'tags': ['Wallet'], 'version': None,
                                'description': '  Funding link\r\nAttribution tentative.  '}).json()['record']
    assert saved['description'] == 'Funding link\nAttribution tentative.'
    global_record = put(book, ['Token']).json()['record']
    assert 'description' not in global_record
    renamed = book.put(path, json={'tags': ['Renamed'], 'version': saved['version']}).json()['record']
    assert renamed['description'] == saved['description']
    appended = add(book, [addition(scope='eip155:1', tags=['Alias'])]).json()['results'][0]['record']
    assert appended['description'] == saved['description']
    assert appended['tags'] == ['Renamed', 'Alias']
    stale = book.put(path, json={'tags': appended['tags'], 'version': saved['version'], 'description': 'Stale'})
    assert stale.status_code == 409
    assert stale.json()['current']['description'] == saved['description']
    cleared = batch(book, [{'address': ADDRESS, 'scope': 'eip155:1', 'tags': appended['tags'],
                           'version': appended['version'], 'description': ''}]).json()['records'][0]
    assert 'description' not in cleared
    assert len(book.get('/tags').json()['records']) == 2
    assert book.put(path, json={'tags': [], 'version': cleared['version']}).json() == {'record': None}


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
    with TestClient(create_app(database, TOKEN), headers=HEADERS) as client:
        saved = client.put(f'/tags/global/{ADDRESS}', json={
            'tags': ['Wallet'], 'version': None, 'description': '😀' * 1024,
        })
        assert saved.status_code == 200
    with TestClient(create_app(database, TOKEN), headers=HEADERS) as client:
        assert client.get('/tags').json()['records'][0]['description'] == '😀' * 1024


# The same cases tests/tags.test.js reads, so the server and the extension
# cannot come to disagree about which tag lists a book may hold.
@pytest.mark.parametrize('case', json.loads(
    (__import__('pathlib').Path(__file__).parent / 'fixtures/tags.json').read_text(encoding='utf-8')),
    ids=lambda case: case['name'])
def test_tag_rules_match_the_extension(tmp_path, case):
    with TestClient(create_app(tmp_path / 'book.sqlite3', TOKEN)) as client:
        reply = client.put(f'/tags/global/{ADDRESS}', headers=HEADERS,
                           json={'tags': case['tags'], 'version': None})
        if case['stored'] is None:
            assert reply.status_code == 422
        else:
            assert reply.status_code == 200
            assert (reply.json()['record'] or {'tags': []})['tags'] == case['stored']


@pytest.mark.parametrize('case', json.loads(
    (__import__('pathlib').Path(__file__).parent / 'fixtures/sources.json').read_text(encoding='utf-8')),
    ids=lambda case: repr(case['source']))
def test_source_rules_match_the_extension(book, case):
    reply = put(book, ['Treasury'], source=case['source'])
    assert reply.status_code == (200 if case['valid'] else 422)
    if case['valid']:
        assert reply.json()['record']['source'] == case['source']


def test_a_recreated_book_never_answers_an_old_mark_as_unchanged(tmp_path):
    path = tmp_path / 'book.sqlite3'
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as first:
        put(first, ['Treasury'])
        mark = first.get('/tags').headers['etag']
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as restarted:
        assert restarted.get('/tags', headers={'If-None-Match': mark}).status_code == 304
    path.unlink()
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as recreated:
        put(recreated, ['Someone else'])
        answer = recreated.get('/tags', headers={'If-None-Match': mark})
        assert answer.status_code == 200 and answer.json()['records'][0]['tags'] == ['Someone else']


def test_a_book_from_before_marks_had_an_id_is_given_one(tmp_path):
    import sqlite3
    path = tmp_path / 'book.sqlite3'
    create_app(path, TOKEN)
    with sqlite3.connect(path) as connection:
        connection.execute('DROP TABLE book')
        connection.execute('CREATE TABLE book (revision INTEGER NOT NULL)')
        connection.execute('INSERT INTO book VALUES (7)')
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as client:
        mark = client.get('/tags').headers['etag']
        assert mark.endswith('-7"') and len(mark) > 6
    with TestClient(create_app(path, TOKEN), headers=HEADERS) as client:
        assert client.get('/tags').headers['etag'] == mark
