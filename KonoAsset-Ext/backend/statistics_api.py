from .organizer import classify_missing_fields
from .konoasset_store import is_konoasset_running


def statistics(ctx, version):
    assets = ctx.store.list_all_assets()
    unclassified = [a for a in assets if classify_missing_fields(a, a["assetType"])]
    backups = ctx.backup_manager.list_backups()
    queue = ctx.db.list_watch_queue()
    crawl = ctx.db.list_booth_crawl_items()
    licenses = ctx.db.list_licenses()
    outfits = ctx.db.list_outfits()
    updates = ctx.db.list_update_checks()
    return {
        "ok": True,
        "environment": ctx.config.environment,
        "version": version,
        "konoassetRunning": is_konoasset_running(),
        "konoassetDataDir": str(ctx.config.konoasset_path),
        "counts": {
            "assets": len(assets),
            "unclassified": len(unclassified),
            "backups": len(backups),
            "watchQueuePending": sum(1 for q in queue if q["status"] == "pending"),
            "watchQueueDuplicate": sum(1 for q in queue if q["status"] == "duplicate"),
            "boothCrawlTotal": len(crawl),
            "licensedAssets": len(licenses),
            "unityProjects": len(ctx.config.unity_projects),
            "outfits": len(outfits),
            "updatesAvailable": sum(1 for u in updates if u.get("has_update")),
        },
    }
