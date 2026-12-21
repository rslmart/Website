"""Lambda entry ``Snow.pipeline.snow.handler`` on moto S3.

The merge, empty-pass, failure-kind and post-put cases live in
test_snow_updater.py and run through the same ``run`` flow. These cover only
what the Lambda adds: the wiring, the S3-reading dry run, meta.json repair on
a version mismatch, raising on failure, and a 403 meta.json read as missing.
Recorded WSDOT bodies only; no live requests.
"""

import json
import traceback
from pathlib import Path

import pytest

import Snow.pipeline.snow as snow
from Snow.tests import test_snow_updater as base

BUCKET = base.BUCKET
KEY = snow.DEFAULT_OBJECT_KEY
META_KEY = "snow/meta.json"
TEMPLATE = Path(__file__).resolve().parents[1] / "lambda" / "template.yaml"


@pytest.fixture
def lambda_env(moto_s3, monkeypatch, tmp_path):
    """Bucket holding the history pair's data key, a distribution, the env."""
    base._freeze(monkeypatch)
    monkeypatch.setattr(snow.time, "sleep", lambda _seconds: None)
    # Lambda's working directory is read-only: nothing may be written there.
    monkeypatch.chdir(tmp_path)
    distribution_id = base._distribution()
    moto_s3.create_bucket(Bucket=BUCKET)
    moto_s3.put_object(Bucket=BUCKET, Key=KEY, Body=json.dumps(base._history()).encode())
    monkeypatch.setenv("BUCKET_NAME", BUCKET)
    monkeypatch.setenv("DISTRIBUTION_ID", distribution_id)
    base._stub(monkeypatch, default=base._current_body())
    return moto_s3, distribution_id


def _keys(s3):
    return sorted(item["Key"] for item in s3.list_objects_v2(Bucket=BUCKET).get("Contents", []))


def _meta(s3):
    return json.loads(s3.get_object(Bucket=BUCKET, Key=META_KEY)["Body"].read())


def _published(s3, distribution_id):
    """One real run, so the pair is current. Returns the data bytes."""
    snow.handler({}, None)
    assert base._invalidation_paths(distribution_id) == [["/" + KEY, "/" + META_KEY]]
    return base._s3_bytes(s3)


def test_handler_publishes_through_the_shared_flow(lambda_env, tmp_path, capsys):
    s3, distribution_id = lambda_env
    template = TEMPLATE.read_text()
    assert "Handler: snow.handler" in template
    assert "CodeUri: ../pipeline" in template

    result = snow.handler({"source": "aws.events", "detail-type": "Scheduled Event"}, None)

    assert result["dryRun"] is False
    assert result["changed"] is True
    assert result["metaRepaired"] is False
    assert [entry["pass"] for entry in result["passes"]] == [name for name, *_ in snow.PASSES]
    assert {entry["through"] for entry in result["passes"]} == {"2026-11-04"}
    stored = json.loads(base._s3_bytes(s3))
    assert stored["Stevens_Pass_US-2"]["2026"] == base._current_body()
    assert stored["Stevens_Pass_US-2"]["2015"] == base._history()["Stevens_Pass_US-2"]["2015"]
    base._assert_meta(_meta(s3), stored, base.STAMP)
    assert base._invalidation_paths(distribution_id) == [["/" + KEY, "/" + META_KEY]]
    out = capsys.readouterr().out
    assert "changed" in out.splitlines()
    assert json.loads(out.splitlines()[-1]) == result
    assert list(tmp_path.iterdir()) == []


def _record_gets(monkeypatch):
    gets = []
    saved = snow.aws_clients

    def recording():
        client, cloudfront = saved()
        original = client.get_object

        def get_object(**kwargs):
            gets.append(kwargs["Key"])
            return original(**kwargs)

        client.get_object = get_object
        return client, cloudfront

    monkeypatch.setattr(snow, "aws_clients", recording)
    return gets


def test_dry_run_reads_s3_and_writes_nothing(lambda_env, tmp_path, monkeypatch):
    s3, distribution_id = lambda_env
    before = base._s3_bytes(s3)
    gets = _record_gets(monkeypatch)

    result = snow.handler({"dryRun": True}, None)

    assert gets == [KEY, META_KEY]

    assert result["dryRun"] is True
    assert result["changed"] is True
    assert len(result["passes"]) == len(snow.PASSES)
    assert all(entry["days"] == 2 for entry in result["passes"])
    assert base._s3_bytes(s3) == before
    assert _keys(s3) == [KEY]
    assert base._invalidation_paths(distribution_id) == []
    assert list(tmp_path.iterdir()) == []


def test_unchanged_run_repairs_meta_with_another_version(lambda_env):
    s3, distribution_id = lambda_env
    written = _published(s3, distribution_id)
    stale = dict(_meta(s3), version="sha256:" + "0" * 64)
    s3.put_object(Bucket=BUCKET, Key=META_KEY, Body=json.dumps(stale).encode())

    dry = snow.handler({"dryRun": True}, None)
    assert (dry["changed"], dry["metaRepaired"]) == (False, True)
    assert _meta(s3) == stale
    assert len(base._invalidation_paths(distribution_id)) == 1

    result = snow.handler({}, None)

    assert result["changed"] is False
    assert result["metaRepaired"] is True
    assert base._s3_bytes(s3) == written
    base._assert_meta(_meta(s3), json.loads(written), base.STAMP)
    assert len(base._invalidation_paths(distribution_id)) == 2


def test_handler_raises_and_writes_nothing_on_failure(lambda_env, monkeypatch):
    s3, distribution_id = lambda_env
    before = base._s3_bytes(s3)
    base._stub(monkeypatch, {("1", 2026): b"not-json"}, default=base._current_body())

    with pytest.raises(snow.SnowError, match="corrupt JSON"):
        snow.handler({}, None)

    assert base._s3_bytes(s3) == before
    assert _keys(s3) == [KEY]
    assert base._invalidation_paths(distribution_id) == []


def test_meta_403_is_read_as_missing(lambda_env, monkeypatch):
    """Without s3:ListBucket, AWS answers a missing meta.json with 403."""
    s3, distribution_id = lambda_env
    written = _published(s3, distribution_id)
    s3.delete_object(Bucket=BUCKET, Key=META_KEY)
    saved = snow.aws_clients

    def no_list_bucket():
        client, cloudfront = saved()
        original = client.get_object

        def get_object(**kwargs):
            if kwargs["Key"] == META_KEY:
                raise client.exceptions.ClientError(
                    {
                        "Error": {"Code": "AccessDenied", "Message": "Access Denied"},
                        "ResponseMetadata": {"HTTPStatusCode": 403},
                    },
                    "GetObject",
                )
            return original(**kwargs)

        client.get_object = get_object
        return client, cloudfront

    monkeypatch.setattr(snow, "aws_clients", no_list_bucket)

    assert snow.handler({}, None)["metaRepaired"] is True

    assert base._s3_bytes(s3) == written
    base._assert_meta(_meta(s3), json.loads(written), base.STAMP)
    assert len(base._invalidation_paths(distribution_id)) == 2


def test_non_finite_number_is_never_published(lambda_env, monkeypatch):
    """1e999 decodes to inf; json.dumps would write Infinity, which is not JSON."""
    s3, distribution_id = lambda_env
    written = _published(s3, distribution_id)
    s3.delete_object(Bucket=BUCKET, Key=META_KEY)
    body = base._current_body()
    body[0]["unknownField"] = "INF"
    raw = json.dumps(body).replace('"INF"', "1e999").encode()
    base._stub(monkeypatch, {("10", 2026): raw}, default=base._current_body())
    for event in ({"dryRun": True}, {}):
        with pytest.raises(snow.SnowError, match="non-finite"):
            snow.handler(event, None)
    assert base._s3_bytes(s3) == written

    # Stored Infinity with nothing new from WSDOT: no meta repair either.
    tampered = written.replace(b'"displayOrder": 1', b'"displayOrder": Infinity', 1)
    assert tampered != written
    s3.put_object(Bucket=BUCKET, Key=KEY, Body=tampered)
    base._stub(monkeypatch, default=base._current_body())
    for event in ({"dryRun": True}, {}):
        with pytest.raises(snow.SnowError, match="non-finite"):
            snow.handler(event, None)

    assert base._s3_bytes(s3) == tampered
    assert _keys(s3) == [KEY]
    assert len(base._invalidation_paths(distribution_id)) == 1


def test_read_error_does_not_name_the_bucket(lambda_env, monkeypatch, capsys):
    """Network errors carry the virtual-hosted URL, which names the bucket."""
    from botocore.exceptions import EndpointConnectionError

    secret = "synthetic-private-bucket-7f3a"
    monkeypatch.setenv("BUCKET_NAME", secret)
    saved = snow.aws_clients

    def unreachable():
        client, cloudfront = saved()

        def get_object(**_kwargs):
            raise EndpointConnectionError(endpoint_url=f"https://{secret}.s3.amazonaws.com/{KEY}")

        client.get_object = get_object
        return client, cloudfront

    monkeypatch.setattr(snow, "aws_clients", unreachable)

    with pytest.raises(snow.SnowError) as raised:
        snow.handler({}, None)

    shown = "".join(traceback.format_exception(raised.value)) + str(capsys.readouterr())
    assert str(raised.value) == f"could not read {KEY}: EndpointConnectionError"
    assert secret not in shown
